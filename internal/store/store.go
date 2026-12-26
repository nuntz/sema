package store

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"math/rand/v2"
	"net/url"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/dynamodb/attributevalue"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/feedback"
	"github.com/nuntz/sema/internal/score"
)

type dynamoAPI interface {
	BatchGetItem(context.Context, *dynamodb.BatchGetItemInput, ...func(*dynamodb.Options)) (*dynamodb.BatchGetItemOutput, error)
	BatchWriteItem(context.Context, *dynamodb.BatchWriteItemInput, ...func(*dynamodb.Options)) (*dynamodb.BatchWriteItemOutput, error)
	DeleteItem(context.Context, *dynamodb.DeleteItemInput, ...func(*dynamodb.Options)) (*dynamodb.DeleteItemOutput, error)
	GetItem(context.Context, *dynamodb.GetItemInput, ...func(*dynamodb.Options)) (*dynamodb.GetItemOutput, error)
	PutItem(context.Context, *dynamodb.PutItemInput, ...func(*dynamodb.Options)) (*dynamodb.PutItemOutput, error)
	Query(context.Context, *dynamodb.QueryInput, ...func(*dynamodb.Options)) (*dynamodb.QueryOutput, error)
	UpdateItem(context.Context, *dynamodb.UpdateItemInput, ...func(*dynamodb.Options)) (*dynamodb.UpdateItemOutput, error)
	TransactWriteItems(context.Context, *dynamodb.TransactWriteItemsInput, ...func(*dynamodb.Options)) (*dynamodb.TransactWriteItemsOutput, error)
}

type s3API interface {
	CopyObject(context.Context, *s3.CopyObjectInput, ...func(*s3.Options)) (*s3.CopyObjectOutput, error)
	DeleteObject(context.Context, *s3.DeleteObjectInput, ...func(*s3.Options)) (*s3.DeleteObjectOutput, error)
	GetObject(context.Context, *s3.GetObjectInput, ...func(*s3.Options)) (*s3.GetObjectOutput, error)
	HeadObject(context.Context, *s3.HeadObjectInput, ...func(*s3.Options)) (*s3.HeadObjectOutput, error)
	PutObject(context.Context, *s3.PutObjectInput, ...func(*s3.Options)) (*s3.PutObjectOutput, error)
}

type Store struct {
	// Temporary, opt-in bridge while backfill-item-identities is running.
	legacyReadFallback bool
	db                 dynamoAPI
	s3                 s3API
	table              string
	bucket             string
	contentURL         string
	sleep              func(context.Context, time.Duration) error
	now                func() time.Time
}

const (
	feedIndexPK                   = "FEED"
	userIndexPK                   = "USER"
	itemsForFeedsPageBudget       = 5
	unreadItemsForFeedsPageBudget = 100
)

type itemProjection struct {
	expression string
	names      map[string]string
}

var listItemProjection = newItemProjection("vector", "image_vector", "search_text")

var feedCounterAttributes = map[string]bool{
	"body_outcomes": true, "link_item_count": true, "item_count": true, "extraction_failures": true, "media_failures": true,
	"extraction_quality_total": true, "extraction_sample": true,
}

func newItemProjection(excluded ...string) itemProjection {
	exclusions := make(map[string]bool, len(excluded))
	for _, name := range excluded {
		exclusions[name] = true
	}

	typeOfItem := reflect.TypeOf(domain.Item{})
	names := make(map[string]string, typeOfItem.NumField())
	aliases := make([]string, 0, typeOfItem.NumField())
	for index := range typeOfItem.NumField() {
		tag := typeOfItem.Field(index).Tag.Get("dynamodbav")
		name := strings.Split(tag, ",")[0]
		if name == "" || name == "-" || exclusions[name] {
			continue
		}
		alias := fmt.Sprintf("#item%d", index)
		if name == "ttl" {
			alias = "#ttl"
		}
		names[alias] = name
		aliases = append(aliases, alias)
	}
	return itemProjection{expression: strings.Join(aliases, ", "), names: names}
}

func New(db dynamoAPI, objects s3API, table, bucket, contentURL string) *Store {
	return &Store{db: db, s3: objects, table: table, bucket: bucket, contentURL: strings.TrimRight(contentURL, "/"), sleep: sleepWithContext, now: time.Now}
}

func sleepWithContext(ctx context.Context, duration time.Duration) error {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Store) EnsureUser(ctx context.Context, userID, email string) error {
	now := domain.Timestamp(time.Now())
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table),
		Key:       key(domain.UserPK(userID), "PROFILE"),
		UpdateExpression: aws.String("SET email = if_not_exists(email, :email), created_at = if_not_exists(created_at, :now), " +
			"order_pref = if_not_exists(order_pref, :order), heart_count = if_not_exists(heart_count, :zero), signal_count = if_not_exists(signal_count, :zero), " +
			"gsi1pk = :users, next_fetch_at = if_not_exists(next_fetch_at, :now) REMOVE #read_boundary"),
		ExpressionAttributeNames: map[string]string{"#read_boundary": "read_boundary_ts"},
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":email": &types.AttributeValueMemberS{Value: email},
			":now":   &types.AttributeValueMemberS{Value: now},
			":order": &types.AttributeValueMemberS{Value: string(domain.OrderInterest)},
			":zero":  &types.AttributeValueMemberN{Value: "0"},
			":users": &types.AttributeValueMemberS{Value: userIndexPK},
		},
	})
	return err
}

func (s *Store) User(ctx context.Context, userID string) (domain.User, error) {
	response, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{TableName: aws.String(s.table), Key: key(domain.UserPK(userID), "PROFILE"), ConsistentRead: aws.Bool(true)})
	if err != nil {
		return domain.User{}, err
	}
	if len(response.Item) == 0 {
		return domain.User{}, ErrNotFound
	}
	var user domain.User
	return user, attributevalue.UnmarshalMap(response.Item, &user)
}

func (s *Store) UpdateUser(ctx context.Context, userID string, order *domain.Order, position, tag, feed *string) error {
	sets := make([]string, 0, 4)
	values := make(map[string]types.AttributeValue)
	if order != nil {
		sets = append(sets, "order_pref = :order")
		values[":order"] = &types.AttributeValueMemberS{Value: string(*order)}
	}
	if position != nil {
		sets = append(sets, "interest_position = :position")
		values[":position"] = &types.AttributeValueMemberS{Value: *position}
	}
	if tag != nil {
		sets = append(sets, "tag_pref = :tag")
		values[":tag"] = &types.AttributeValueMemberS{Value: *tag}
	}
	if feed != nil {
		sets = append(sets, "feed_pref = :feed")
		values[":feed"] = &types.AttributeValueMemberS{Value: *feed}
	}
	if len(sets) == 0 {
		return nil
	}
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), "PROFILE"),
		UpdateExpression: aws.String("SET " + strings.Join(sets, ", ")), ExpressionAttributeValues: values,
	})
	return err
}

// PutFeed writes a Feed without moving the user's FeedVersion. It is for the
// worker and backfills, whose changes other API instances pick up when their
// Feed cache expires; API handlers write through SaveFeeds and DeleteFeed.
func (s *Store) PutFeed(ctx context.Context, feed domain.Feed) error {
	feed.Connector = domain.FeedConnector(feed)
	if feed.Muted {
		feed.GSI1PK = ""
	} else {
		feed.GSI1PK = feedIndexPK
	}
	item, err := attributevalue.MarshalMap(feed)
	if err != nil {
		return err
	}
	names := make(map[string]string)
	values := make(map[string]types.AttributeValue)
	sets, removes := []string{}, []string{}
	typeOfFeed := reflect.TypeOf(domain.Feed{})
	for index := range typeOfFeed.NumField() {
		name := strings.Split(typeOfFeed.Field(index).Tag.Get("dynamodbav"), ",")[0]
		if name == "" || name == "-" || name == "PK" || name == "SK" || feedCounterAttributes[name] {
			continue
		}
		alias := fmt.Sprintf("#feed%d", index)
		names[alias] = name
		if value, ok := item[name]; ok {
			placeholder := fmt.Sprintf(":feed%d", index)
			sets = append(sets, alias+" = "+placeholder)
			values[placeholder] = value
		} else {
			removes = append(removes, alias)
		}
	}
	expression := "SET " + strings.Join(sets, ", ")
	if len(removes) > 0 {
		expression += " REMOVE " + strings.Join(removes, ", ")
	}
	_, err = s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(feed.PK, feed.SK), UpdateExpression: aws.String(expression),
		ExpressionAttributeNames: names, ExpressionAttributeValues: values,
	})
	return err
}

// saveFeedsConcurrency bounds an OPML import's parallel Feed writes.
const saveFeedsConcurrency = 20

// SaveFeeds writes a user's Feeds, as a user's own edits, and returns their
// new FeedVersion, or 0 when nothing was written. The version moves once,
// after the writes, so an instance that sees it also sees them; failed
// writes move it too, as change describes.
func (s *Store) SaveFeeds(ctx context.Context, userID string, feeds []domain.Feed) (int64, error) {
	pk := domain.UserPK(userID)
	for _, feed := range feeds {
		if feed.PK != pk {
			return 0, fmt.Errorf("feed %s belongs to %s, not %s", feed.FeedID, feed.PK, pk)
		}
	}
	return s.change(ctx, userID, domain.FeedVersionSK, func(s *Store) error {
		semaphore := make(chan struct{}, saveFeedsConcurrency)
		writeErrors := make([]error, len(feeds))
		var group sync.WaitGroup
		for index, feed := range feeds {
			group.Go(func() {
				semaphore <- struct{}{}
				defer func() { <-semaphore }()
				writeErrors[index] = s.PutFeed(ctx, feed)
			})
		}
		group.Wait()
		return errors.Join(writeErrors...)
	})
}

// FeedVersion returns how many SaveFeeds and DeleteFeed calls have attempted
// to change the user's Feeds; 0 before the first. Read it before Feeds: Feeds loaded
// after a version can only be newer than it, never older.
func (s *Store) FeedVersion(ctx context.Context, userID string) (int64, error) {
	return s.version(ctx, userID, domain.FeedVersionSK)
}

func (s *Store) Feed(ctx context.Context, userID, feedID string) (domain.Feed, error) {
	response, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.FeedSK(feedID)), ConsistentRead: aws.Bool(true)})
	if err != nil {
		return domain.Feed{}, err
	}
	if len(response.Item) == 0 {
		return domain.Feed{}, ErrNotFound
	}
	var feed domain.Feed
	if err := attributevalue.UnmarshalMap(response.Item, &feed); err != nil {
		return domain.Feed{}, err
	}
	feed.Connector = domain.FeedConnector(feed)
	return feed, nil
}

func (s *Store) Feeds(ctx context.Context, userID string) ([]domain.Feed, error) {
	feeds := []domain.Feed{}
	var start map[string]types.AttributeValue
	for {
		response, err := s.db.Query(ctx, &dynamodb.QueryInput{
			TableName: aws.String(s.table), KeyConditionExpression: aws.String("PK = :pk AND begins_with(SK, :prefix)"),
			ExpressionAttributeValues: map[string]types.AttributeValue{
				":pk": &types.AttributeValueMemberS{Value: domain.UserPK(userID)}, ":prefix": &types.AttributeValueMemberS{Value: "F#"},
			}, ExclusiveStartKey: start,
			// A Feed edit just taken by another API instance must be visible.
			ConsistentRead: aws.Bool(true),
		})
		if err != nil {
			return nil, err
		}
		var page []domain.Feed
		if err := attributevalue.UnmarshalListOfMaps(response.Items, &page); err != nil {
			return nil, err
		}
		for i := range page {
			page[i].Connector = domain.FeedConnector(page[i])
			if page[i].Tags == nil {
				page[i].Tags = []string{}
			}
		}
		feeds = append(feeds, page...)
		start = response.LastEvaluatedKey
		if len(start) == 0 {
			return feeds, nil
		}
	}
}

func (s *Store) DueFeeds(ctx context.Context, now time.Time) ([]domain.Feed, error) {
	result := []domain.Feed{}
	type feedKey struct {
		PK string `dynamodbav:"PK"`
		SK string `dynamodbav:"SK"`
	}
	var start map[string]types.AttributeValue
	for {
		response, err := s.db.Query(ctx, &dynamodb.QueryInput{
			TableName: aws.String(s.table), IndexName: aws.String("by-next-fetch"),
			KeyConditionExpression: aws.String("gsi1pk = :feed AND next_fetch_at <= :now"),
			ExpressionAttributeValues: map[string]types.AttributeValue{
				":feed": &types.AttributeValueMemberS{Value: feedIndexPK}, ":now": &types.AttributeValueMemberS{Value: domain.Timestamp(now)},
			}, ExclusiveStartKey: start,
		})
		if err != nil {
			return nil, err
		}
		var page []feedKey
		if err := attributevalue.UnmarshalListOfMaps(response.Items, &page); err != nil {
			return nil, err
		}
		for _, feed := range page {
			result = append(result, domain.Feed{PK: feed.PK, SK: feed.SK, FeedID: strings.TrimPrefix(feed.SK, "F#")})
		}
		start = response.LastEvaluatedKey
		if len(start) == 0 {
			return result, nil
		}
	}
}

// FeedStatuses returns every scheduled Feed with only the state that says whether
// it is failing: its connector, mute state, error count and refusal time. It
// reads the feed-status index, which shares by-next-fetch's keys but projects
// those attributes, so the scheduler pays for a few bytes per Feed each minute.
func (s *Store) FeedStatuses(ctx context.Context) ([]domain.Feed, error) {
	result := []domain.Feed{}
	var start map[string]types.AttributeValue
	for {
		response, err := s.db.Query(ctx, &dynamodb.QueryInput{
			TableName: aws.String(s.table), IndexName: aws.String("feed-status"),
			KeyConditionExpression:    aws.String("gsi1pk = :feed"),
			ExpressionAttributeValues: map[string]types.AttributeValue{":feed": &types.AttributeValueMemberS{Value: feedIndexPK}},
			ExclusiveStartKey:         start,
		})
		if err != nil {
			return nil, err
		}
		var page []domain.Feed
		if err := attributevalue.UnmarshalListOfMaps(response.Items, &page); err != nil {
			return nil, err
		}
		for _, feed := range page {
			// Profiles written before the USER marker still carry FEED.
			if !strings.HasPrefix(feed.SK, "F#") {
				continue
			}
			result = append(result, domain.Feed{
				PK: feed.PK, SK: feed.SK, FeedID: strings.TrimPrefix(feed.SK, "F#"), Connector: domain.FeedConnector(feed),
				Muted: feed.Muted, ErrorCount: feed.ErrorCount, RefusedSince: feed.RefusedSince,
			})
		}
		start = response.LastEvaluatedKey
		if len(start) == 0 {
			return result, nil
		}
	}
}

func (s *Store) ScheduleFeed(ctx context.Context, userID, feedID string, next time.Time) error {
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.FeedSK(feedID)),
		UpdateExpression: aws.String("SET next_fetch_at = :next, gsi1pk = :feed"),
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":next": &types.AttributeValueMemberS{Value: domain.Timestamp(next)}, ":feed": &types.AttributeValueMemberS{Value: feedIndexPK},
		},
	})
	return err
}

func (s *Store) ClaimFeed(ctx context.Context, userID, feedID string, due, next time.Time) (bool, error) {
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.FeedSK(feedID)),
		UpdateExpression:    aws.String("SET next_fetch_at = :next, gsi1pk = :feed"),
		ConditionExpression: aws.String("next_fetch_at <= :due AND (attribute_not_exists(muted) OR muted = :false)"),
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":due":   &types.AttributeValueMemberS{Value: domain.Timestamp(due)},
			":next":  &types.AttributeValueMemberS{Value: domain.Timestamp(next)},
			":feed":  &types.AttributeValueMemberS{Value: feedIndexPK},
			":false": &types.AttributeValueMemberBOOL{Value: false},
		},
	})
	if err == nil {
		return true, nil
	}
	var conditional *types.ConditionalCheckFailedException
	if errors.As(err, &conditional) {
		return false, nil
	}
	return false, err
}

// DeleteFeed deletes a user's Feed and returns their new FeedVersion, moved
// after the delete, even a failed one, as change describes.
func (s *Store) DeleteFeed(ctx context.Context, userID, feedID string) (int64, error) {
	return s.change(ctx, userID, domain.FeedVersionSK, func(s *Store) error {
		_, err := s.db.DeleteItem(ctx, &dynamodb.DeleteItemInput{TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.FeedSK(feedID))})
		return err
	})
}

// Known says whether Sema already knows an entry, and what it matched.
type Known int

const (
	NotKnown Known = iota
	KnownByID
	// KnownByLink is an entry whose Item ID is new but whose link its Feed has
	// already served.
	KnownByLink
)

// ItemKnown reports whether Sema already knows the entry, by its Item ID or
// else by the link its Feed gave, so a Republish is ignored (ADR 0008). It
// never writes. A live identity row still answers for rejected entries, and
// for Kept Items written before known markers existed until Unkeep gives them
// one.
func (s *Store) ItemKnown(ctx context.Context, userID, feedID, itemID, link string) (Known, error) {
	marked, err := s.markerExists(ctx, userID, domain.ItemKnownSK(itemID))
	if err != nil {
		return NotKnown, err
	}
	if marked {
		return KnownByID, nil
	}
	response, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.ItemIdentitySK(itemID)),
		ProjectionExpression: aws.String("PK, #ttl"), ExpressionAttributeNames: map[string]string{"#ttl": "ttl"},
	})
	if err != nil {
		return NotKnown, err
	}
	if len(response.Item) > 0 {
		var identity domain.ItemIdentity
		if err := attributevalue.UnmarshalMap(response.Item, &identity); err != nil {
			return NotKnown, err
		}
		if identity.TTL == 0 || identity.TTL > s.now().Unix() {
			return KnownByID, nil
		}
	}
	if link == "" {
		return NotKnown, nil
	}
	marked, err = s.markerExists(ctx, userID, domain.ItemLinkKnownSK(feedID, link))
	if err != nil || !marked {
		return NotKnown, err
	}
	return KnownByLink, nil
}

func (s *Store) markerExists(ctx context.Context, userID, sk string) (bool, error) {
	marker, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), sk),
		ProjectionExpression: aws.String("PK"),
	})
	if err != nil {
		return false, err
	}
	return len(marker.Item) > 0, nil
}

// PutItem's transaction slots, in order: identity, live row, vector, feed
// counters, known marker, link marker. The link marker comes last because an
// Item without a link has none, and its transaction is one slot shorter.
const (
	putItemIdentitySlot = 0
	putItemCounterSlot  = 3
	putItemKnownSlot    = 4
	putItemLinkSlot     = 5
	putItemSlots        = 6
)

// knownMarker remembers forever that Sema knows the Item (ADR 0008).
func knownMarker(pk, itemID string) map[string]types.AttributeValue {
	return map[string]types.AttributeValue{
		"PK": &types.AttributeValueMemberS{Value: pk},
		"SK": &types.AttributeValueMemberS{Value: domain.ItemKnownSK(itemID)},
	}
}

// bodyOutcomeSnapshotStale reports whether PutItem's transaction of sent slots
// failed on the feed counters while Sema did not already know the Item, so a
// fresh body-outcome snapshot can let it through.
func bodyOutcomeSnapshotStale(err error, sent int) bool {
	var canceled *types.TransactionCanceledException
	if !errors.As(err, &canceled) || len(canceled.CancellationReasons) != sent {
		return false
	}
	failed := func(slot int) bool {
		return slot < sent && aws.ToString(canceled.CancellationReasons[slot].Code) == "ConditionalCheckFailed"
	}
	return failed(putItemCounterSlot) && !failed(putItemIdentitySlot) && !failed(putItemKnownSlot) && !failed(putItemLinkSlot)
}

// conflictBackoff sleeps before retrying a transaction that lost to a
// concurrent writer, with full jitter so the losers don't collide again.
// Attempt 0 is the first retry, and it sleeps too.
func (s *Store) conflictBackoff(ctx context.Context, attempt int) error {
	return s.sleep(ctx, rand.N(min(50*time.Millisecond<<attempt, time.Second)))
}

func (s *Store) PutItem(ctx context.Context, item domain.Item) (bool, error) {
	vector, err := attributevalue.MarshalMap(domain.ItemVector{
		PK: item.PK, SK: domain.ItemVectorSK(item.ItemID), Vector: item.Vector,
		ImageVector: item.ImageVector, ImageModelVersion: item.ImageModelVersion, TTL: item.TTL,
	})
	if err != nil {
		return false, err
	}
	item.Vector = nil
	item.ImageVector = nil
	item.ImageModelVersion = ""
	if strings.HasPrefix(item.SK, "I#") {
		item.UnreadPK = item.PK
	}
	encoded, err := attributevalue.MarshalMap(item)
	if err != nil {
		return false, err
	}
	identity, err := attributevalue.MarshalMap(domain.ItemIdentity{
		PK: item.PK, SK: domain.ItemIdentitySK(item.ItemID), ItemSK: item.SK, TTL: item.TTL,
	})
	if err != nil {
		return false, err
	}
	now := &types.AttributeValueMemberN{Value: strconv.FormatInt(s.now().Unix(), 10)}
	transaction := &dynamodb.TransactWriteItemsInput{TransactItems: []types.TransactWriteItem{
		{Put: &types.Put{
			TableName: aws.String(s.table), Item: identity, ConditionExpression: aws.String("attribute_not_exists(SK) OR #ttl <= :now"),
			ExpressionAttributeNames: map[string]string{"#ttl": "ttl"}, ExpressionAttributeValues: map[string]types.AttributeValue{":now": now},
		}},
		{Put: &types.Put{
			TableName: aws.String(s.table), Item: encoded, ConditionExpression: aws.String("attribute_not_exists(SK) OR #ttl <= :now"),
			ExpressionAttributeNames: map[string]string{"#ttl": "ttl"}, ExpressionAttributeValues: map[string]types.AttributeValue{":now": now},
		}},
		{Put: &types.Put{
			TableName: aws.String(s.table), Item: vector, ConditionExpression: aws.String("attribute_not_exists(SK) OR #ttl <= :now"),
			ExpressionAttributeNames: map[string]string{"#ttl": "ttl"}, ExpressionAttributeValues: map[string]types.AttributeValue{":now": now},
		}},
		{Update: feedCounterUpdate(s.table, item)},
		{Put: &types.Put{
			TableName: aws.String(s.table), Item: knownMarker(item.PK, item.ItemID), ConditionExpression: aws.String("attribute_not_exists(SK)"),
		}},
	}}
	if item.URL != "" {
		transaction.TransactItems = append(transaction.TransactItems, types.TransactWriteItem{Put: &types.Put{
			TableName: aws.String(s.table), Item: key(item.PK, domain.ItemLinkKnownSK(item.FeedID, item.URL)), ConditionExpression: aws.String("attribute_not_exists(SK)"),
		}})
	}
	const maxAttempts = 5
	for attempt := range maxAttempts {
		_, err = s.db.TransactWriteItems(ctx, transaction)
		if err == nil {
			return true, nil
		}
		stale := item.RecordBodyOutcome && bodyOutcomeSnapshotStale(err, len(transaction.TransactItems))
		if !stale && transactionConditionFailed(err) {
			return false, nil
		}
		retryable := stale || transactionConflicted(err)
		if !retryable || attempt == maxAttempts-1 {
			return false, err
		}
		if sleepErr := s.conflictBackoff(ctx, attempt); sleepErr != nil {
			return false, sleepErr
		}
		if !stale {
			continue
		}
		// Another item advanced the window. Refresh only the outcome snapshot;
		// the item identity and all counters still commit in one transaction.
		// Read after the sleep: a snapshot read before it goes stale during it (#171).
		current, readErr := s.Feed(ctx, strings.TrimPrefix(item.PK, "U#"), item.FeedID)
		if errors.Is(readErr, ErrNotFound) {
			return false, nil
		}
		if readErr != nil {
			return false, readErr
		}
		item.BodyOutcomesBefore = current.BodyOutcomes
		transaction.TransactItems[putItemCounterSlot].Update = feedCounterUpdate(s.table, item)
		// The SDK pinned an idempotency token on the first attempt; DynamoDB
		// rejects that token once the request parameters change.
		transaction.ClientRequestToken = nil
	}
	return false, err
}

// PutItemFailure records a terminal validation failure at the same stable
// identity key used by successful items so feed fetches do not enqueue it
// again during the retention window.
func (s *Store) PutItemFailure(ctx context.Context, userID, itemID string, ttl int64) error {
	if userID == "" || itemID == "" || ttl == 0 {
		return errors.New("item failure identity and ttl are required")
	}
	marker, err := attributevalue.MarshalMap(domain.ItemIdentity{
		PK: domain.UserPK(userID), SK: domain.ItemIdentitySK(itemID), TTL: ttl,
	})
	if err != nil {
		return err
	}
	_, err = s.db.PutItem(ctx, &dynamodb.PutItemInput{
		TableName: aws.String(s.table), Item: marker,
		ConditionExpression:      aws.String("attribute_not_exists(SK) OR #ttl <= :now"),
		ExpressionAttributeNames: map[string]string{"#ttl": "ttl"},
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":now": &types.AttributeValueMemberN{Value: strconv.FormatInt(time.Now().Unix(), 10)},
		},
	})
	var conditional *types.ConditionalCheckFailedException
	if errors.As(err, &conditional) {
		return nil
	}
	return err
}

// ReconcileItemIdentity creates or refreshes the stable identity marker and
// removes known duplicate live rows as one operation. The caller chooses the
// canonical row; read, signal, behaviour, and archive state are all keyed by
// item_id and therefore remain shared by every duplicate.
func (s *Store) ReconcileItemIdentity(ctx context.Context, userID string, canonical domain.Item, duplicates []domain.Item) error {
	if canonical.ItemID == "" || canonical.PK != domain.UserPK(userID) {
		return errors.New("invalid canonical item identity")
	}
	identity, err := attributevalue.MarshalMap(domain.ItemIdentity{
		PK: canonical.PK, SK: domain.ItemIdentitySK(canonical.ItemID), ItemSK: canonical.SK, TTL: canonical.TTL,
	})
	if err != nil {
		return err
	}
	writes := []types.TransactWriteItem{{Put: &types.Put{TableName: aws.String(s.table), Item: identity}}}

	archiveSK, heartedTS := canonical.ArchiveSK, canonical.HeartedTS
	for _, duplicate := range duplicates {
		if duplicate.ItemID != canonical.ItemID || duplicate.PK != canonical.PK || duplicate.SK == canonical.SK {
			return errors.New("invalid duplicate item identity")
		}
		if archiveSK == "" && duplicate.ArchiveSK != "" {
			archiveSK = duplicate.ArchiveSK
		}
		if heartedTS == "" && duplicate.HeartedTS != "" {
			heartedTS = duplicate.HeartedTS
		}
		writes = append(writes, types.TransactWriteItem{Delete: &types.Delete{
			TableName: aws.String(s.table), Key: key(duplicate.PK, duplicate.SK),
			ConditionExpression: aws.String("item_id = :item_id"),
			ExpressionAttributeValues: map[string]types.AttributeValue{
				":item_id": &types.AttributeValueMemberS{Value: canonical.ItemID},
			},
		}})
	}
	if archiveSK != canonical.ArchiveSK || heartedTS != canonical.HeartedTS {
		sets := make([]string, 0, 2)
		values := map[string]types.AttributeValue{":item_id": &types.AttributeValueMemberS{Value: canonical.ItemID}}
		if archiveSK != "" {
			sets = append(sets, "archive_sk = :archive")
			values[":archive"] = &types.AttributeValueMemberS{Value: archiveSK}
		}
		if heartedTS != "" {
			sets = append(sets, "hearted_ts = :hearted")
			values[":hearted"] = &types.AttributeValueMemberS{Value: heartedTS}
		}
		writes = append(writes, types.TransactWriteItem{Update: &types.Update{
			TableName: aws.String(s.table), Key: key(canonical.PK, canonical.SK),
			UpdateExpression:    aws.String("SET " + strings.Join(sets, ", ")),
			ConditionExpression: aws.String("item_id = :item_id"), ExpressionAttributeValues: values,
		}})
	}
	if archiveSK != "" {
		permanent, err := attributevalue.MarshalMap(archiveIdentity(userID, archiveSK, canonical))
		if err != nil {
			return err
		}
		writes[0].Put.Item = permanent
	}
	if len(writes) > 100 {
		return fmt.Errorf("item %s has too many duplicate rows to reconcile atomically", canonical.ItemID)
	}
	_, err = s.db.TransactWriteItems(ctx, &dynamodb.TransactWriteItemsInput{TransactItems: writes})
	return err
}

// OverwriteItem is reserved for replay: unlike PutItem it intentionally
// updates worker-owned fields without replacing concurrent archive state. It
// leaves story_id alone: MergeMatches places a stored Item in its Cluster.
func (s *Store) OverwriteItem(ctx context.Context, item domain.Item) error {
	vector, err := attributevalue.MarshalMap(domain.ItemVector{
		PK: item.PK, SK: domain.ItemVectorSK(item.ItemID), Vector: item.Vector,
		ImageVector: item.ImageVector, ImageModelVersion: item.ImageModelVersion, TTL: item.TTL,
	})
	if err != nil {
		return err
	}
	item.Vector = nil
	item.ImageVector = nil
	item.ImageModelVersion = ""
	encoded, err := attributevalue.MarshalMap(item)
	if err != nil {
		return err
	}
	names := map[string]string{}
	values := map[string]types.AttributeValue{}
	sets, removes := []string{}, []string{}
	// Include omitted fields so replay can clear obsolete extraction metadata.
	for _, field := range strings.Fields("feed_pk item_id feed_id feed_title connector favicon_key url external_url post_type title summary search_text summary_source description author display_date published_ts fetched_ts media_key media_variants media_source_url media_w media_h media_type video_id is_short body_key has_body extract_quality score size model_version why ttl") {
		name := "#" + field
		names[name] = field
		if value, ok := encoded[field]; ok {
			values[":"+field] = value
			sets = append(sets, name+" = :"+field)
		} else {
			removes = append(removes, name)
		}
	}
	// Remove legacy inline embeddings; the split vector row is authoritative.
	for _, field := range []string{"vector", "image_vector", "image_model_version"} {
		names["#"+field] = field
		removes = append(removes, "#"+field)
	}
	expression := "SET " + strings.Join(sets, ", ") + " REMOVE " + strings.Join(removes, ", ")
	_, err = s.db.TransactWriteItems(ctx, &dynamodb.TransactWriteItemsInput{TransactItems: []types.TransactWriteItem{
		{Update: &types.Update{TableName: aws.String(s.table), Key: key(item.PK, item.SK),
			UpdateExpression: aws.String(expression), ConditionExpression: aws.String("attribute_exists(PK)"),
			ExpressionAttributeNames: names, ExpressionAttributeValues: values}},
		{Put: &types.Put{TableName: aws.String(s.table), Item: vector}},
	}})
	// A deleted live row is a terminal replay outcome. Preserve retries for
	// conflicts, throttling, and other transaction failures.
	var canceled *types.TransactionCanceledException
	if errors.As(err, &canceled) && len(canceled.CancellationReasons) == 2 &&
		aws.ToString(canceled.CancellationReasons[0].Code) == "ConditionalCheckFailed" &&
		aws.ToString(canceled.CancellationReasons[1].Code) == "None" {
		return ErrNotFound
	}
	return err
}

func feedCounterUpdate(table string, item domain.Item) *types.Update {
	extractionFailure, mediaFailure, linkItem := 0, 0, 0
	if !item.HasBody && item.MediaType != "video" {
		if item.LinkItem {
			linkItem = 1
		} else {
			extractionFailure = 1
		}
	}
	if item.MediaKey == "" {
		mediaFailure = 1
	}
	update := &types.Update{
		TableName: aws.String(table), Key: key(item.PK, domain.FeedSK(item.FeedID)),
		UpdateExpression:    aws.String("ADD item_count :one, extraction_sample :one, extraction_failures :extraction_failure, media_failures :media_failure, extraction_quality_total :quality, link_item_count :link_item"),
		ConditionExpression: aws.String("attribute_exists(PK)"),
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":one":                &types.AttributeValueMemberN{Value: "1"},
			":link_item":          &types.AttributeValueMemberN{Value: strconv.Itoa(linkItem)},
			":extraction_failure": &types.AttributeValueMemberN{Value: strconv.Itoa(extractionFailure)},
			":media_failure":      &types.AttributeValueMemberN{Value: strconv.Itoa(mediaFailure)},
			":quality":            &types.AttributeValueMemberN{Value: strconv.FormatFloat(item.ExtractQuality, 'f', -1, 64)},
		},
	}
	if item.RecordBodyOutcome {
		update.UpdateExpression = aws.String("SET body_outcomes = :outcomes " + aws.ToString(update.UpdateExpression))
		update.ExpressionAttributeValues[":outcomes"] = &types.AttributeValueMemberS{Value: domain.AppendBodyOutcome(item.BodyOutcomesBefore, item.HasBody)}
		if item.BodyOutcomesBefore == "" {
			update.ConditionExpression = aws.String("attribute_exists(PK) AND attribute_not_exists(body_outcomes)")
		} else {
			update.ConditionExpression = aws.String("attribute_exists(PK) AND body_outcomes = :before")
			update.ExpressionAttributeValues[":before"] = &types.AttributeValueMemberS{Value: item.BodyOutcomesBefore}
		}
	}
	return update
}

type cursor struct {
	PK    string   `json:"p"`
	SK    string   `json:"k"`
	Score *float64 `json:"s,omitempty"`
}

func (s *Store) Items(ctx context.Context, userID string, order domain.Order, encodedCursor string, limit int, includeRead bool) ([]domain.Item, string, error) {
	items, next, _, err := s.ItemsForFeeds(ctx, userID, order, encodedCursor, limit, includeRead, false, nil, nil, domain.FetchWindow{}, nil)
	return items, next, err
}

// LiveItemIndex returns an entry for every live Item row of the user, oldest
// published first, for the Request snapshot's live Item index. It reads
// eventually consistent.
func (s *Store) LiveItemIndex(ctx context.Context, userID string) ([]domain.LiveItemEntry, error) {
	return s.liveItemEntries(ctx, &dynamodb.QueryInput{
		KeyConditionExpression: aws.String("PK = :pk AND begins_with(SK, :prefix)"),
		FilterExpression:       aws.String("#ttl > :now"),
	}, userID)
}

// UnreadItemIndex returns an entry for every live Item row in the user's
// sparse unread index, which every new Item joins on ingest. Unread rows are
// a subset of live rows, so it never costs more than LiveItemIndex. The index
// is eventually consistent: a row it has not dropped yet may be Read, and a
// new one can be briefly missing.
func (s *Store) UnreadItemIndex(ctx context.Context, userID string) ([]domain.LiveItemEntry, error) {
	return s.liveItemEntries(ctx, &dynamodb.QueryInput{
		IndexName:              aws.String("unread-by-score"),
		KeyConditionExpression: aws.String("unread_pk = :pk"),
		// Only live rows carry unread_pk; the prefix guards against any other
		// row that gains one.
		FilterExpression: aws.String("#ttl > :now AND begins_with(SK, :prefix)"),
	}, userID)
}

// liveItemEntries pages through input, which sets its index, key condition
// and filter over :pk, :prefix and :now.
func (s *Store) liveItemEntries(ctx context.Context, input *dynamodb.QueryInput, userID string) ([]domain.LiveItemEntry, error) {
	input.TableName = aws.String(s.table)
	input.ProjectionExpression = aws.String("item_id, feed_id, fetched_ts, #ttl")
	input.ExpressionAttributeNames = map[string]string{"#ttl": "ttl"}
	input.ExpressionAttributeValues = map[string]types.AttributeValue{
		":pk":     &types.AttributeValueMemberS{Value: domain.UserPK(userID)},
		":prefix": &types.AttributeValueMemberS{Value: "I#"},
		":now":    &types.AttributeValueMemberN{Value: strconv.FormatInt(time.Now().Unix(), 10)},
	}
	entries := []domain.LiveItemEntry{}
	for {
		response, err := s.db.Query(ctx, input)
		if err != nil {
			return nil, err
		}
		var page []domain.LiveItemEntry
		if err := attributevalue.UnmarshalListOfMaps(response.Items, &page); err != nil {
			return nil, err
		}
		entries = append(entries, page...)
		input.ExclusiveStartKey = response.LastEvaluatedKey
		if len(input.ExclusiveStartKey) == 0 {
			return entries, nil
		}
	}
}

// ItemsForFeeds fills a page after applying read-state and feed membership.
// A nil allowedFeedIDs map disables feed filtering; an empty map returns no
// items while still walking the underlying pages until the end or page budget.
// scoped says a Tag or Feed Scope applies, which allowedFeedIDs alone can't: it
// may hold every Feed. A scoped list that includes Read Items gets the larger
// page budget unread lists have, and a scoped Chrono unread list reads the whole
// unread index instead of walking live Items (#172, ADR 0002). The returned read
// anchor is the newest Read Item visited, so that list has none.
func (s *Store) ItemsForFeeds(ctx context.Context, userID string, order domain.Order, encodedCursor string, limit int, includeRead, scoped bool, allowedFeedIDs, excludeItemIDs map[string]bool, window domain.FetchWindow, snapshot map[string]bool) ([]domain.Item, string, *domain.Item, error) {
	if limit < 1 || limit > 100 {
		limit = 100
	}
	start, err := decodeCursor(encodedCursor)
	if err != nil {
		return nil, "", nil, err
	}
	if len(start) > 0 {
		pk, ok := start["PK"].(*types.AttributeValueMemberS)
		_, hasScore := start["score"]
		if !ok || pk.Value != domain.UserPK(userID) || (order == domain.OrderInterest) != hasScore {
			return nil, "", nil, ErrInvalidCursor
		}
	}
	input := &dynamodb.QueryInput{
		TableName: aws.String(s.table), ScanIndexForward: aws.Bool(false), ExclusiveStartKey: start,
		KeyConditionExpression:   aws.String("PK = :pk AND begins_with(SK, :prefix)"),
		FilterExpression:         aws.String("#ttl > :now"),
		ProjectionExpression:     aws.String(listItemProjection.expression),
		ExpressionAttributeNames: listItemProjection.names,
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":pk": &types.AttributeValueMemberS{Value: domain.UserPK(userID)}, ":prefix": &types.AttributeValueMemberS{Value: "I#"},
			":now": &types.AttributeValueMemberN{Value: strconv.FormatInt(time.Now().Unix(), 10)},
		},
	}
	scopedChronoUnread := scoped && order == domain.OrderChrono && !includeRead
	switch {
	case !includeRead && (order == domain.OrderInterest || scopedChronoUnread):
		// Only unread rows carry unread_pk. Kept copies share PK but not the I#
		// prefix, and read markers still filter rows the index has not dropped yet.
		input.IndexName = aws.String("unread-by-score")
		input.KeyConditionExpression = aws.String("unread_pk = :pk")
		input.FilterExpression = aws.String("#ttl > :now AND begins_with(SK, :prefix)")
		if len(input.ExclusiveStartKey) > 0 {
			input.ExclusiveStartKey["unread_pk"] = input.ExclusiveStartKey["PK"]
		}
	case order == domain.OrderInterest:
		input.IndexName = aws.String("by-score")
		input.KeyConditionExpression = aws.String("PK = :pk")
		delete(input.ExpressionAttributeValues, ":prefix")
	}
	var readItemIDs map[string]bool
	pageBudget := itemsForFeedsPageBudget
	if !includeRead {
		readItemIDs, err = s.readSnapshot(ctx, userID, snapshot)
		if err != nil {
			return nil, "", nil, err
		}
		pageBudget = max(10, unreadItemsForFeedsPageBudget*limit/100)
	} else if scoped || !window.From.IsZero() {
		pageBudget = max(10, unreadItemsForFeedsPageBudget*limit/100)
	}
	inList := func(item domain.Item) bool {
		return window.Contains(item.FetchedTS) && (allowedFeedIDs == nil || allowedFeedIDs[item.FeedID]) && !excludeItemIDs[item.ItemID]
	}
	if scopedChronoUnread {
		var after string
		if sk, ok := start["SK"].(*types.AttributeValueMemberS); ok {
			after = sk.Value
		}
		input.ExclusiveStartKey = nil
		items, next, err := s.unreadItemsByPublished(ctx, input, after, limit, func(item domain.Item) bool {
			return inList(item) && !readItemIDs[item.ItemID]
		})
		return items, next, nil, err
	}
	items := []domain.Item{}
	seenItemIDs := make(map[string]bool)
	var newestRead *domain.Item
	var last map[string]types.AttributeValue
	for pages := 0; len(items) < limit && pages < pageBudget; pages++ {
		input.Limit = aws.Int32(100)
		response, err := s.db.Query(ctx, input)
		if err != nil {
			return nil, "", nil, err
		}
		recordQuery(ctx, response.ScannedCount)
		var page []domain.Item
		if err := attributevalue.UnmarshalListOfMaps(response.Items, &page); err != nil {
			return nil, "", nil, err
		}
		if includeRead {
			if err := s.ResolveRead(ctx, userID, page, snapshot); err != nil {
				return nil, "", nil, err
			}
		} else {
			for index := range page {
				page[index].Read = readItemIDs[page[index].ItemID]
			}
		}
		for i, item := range page {
			if !inList(item) || seenItemIDs[item.ItemID] {
				continue
			}
			seenItemIDs[item.ItemID] = true
			if item.Read && newestRead == nil {
				anchor := item
				newestRead = &anchor
			}
			if !includeRead && item.Read {
				continue
			}
			items = append(items, item)
			if len(items) == limit {
				if i < len(page)-1 {
					last = itemPageKey(response.Items[i], order)
				} else {
					last = response.LastEvaluatedKey
				}
				break
			}
		}
		if len(items) == limit {
			break
		}
		last = response.LastEvaluatedKey
		if len(last) == 0 {
			break
		}
		input.ExclusiveStartKey = last
	}
	next, err := encodeCursor(last)
	return items, next, newestRead, err
}

// unreadItemsByPublished returns the Items of the unread index that keep accepts,
// newest first, starting after the SK after unless it is empty. input queries the
// index from its start. The index is in score order, so every call reads all of
// it, with no page budget: stopping early could miss a newer Item (#172).
func (s *Store) unreadItemsByPublished(ctx context.Context, input *dynamodb.QueryInput, after string, limit int, keep func(domain.Item) bool) ([]domain.Item, string, error) {
	unread := []domain.Item{}
	for {
		response, err := s.db.Query(ctx, input)
		if err != nil {
			return nil, "", err
		}
		recordQuery(ctx, response.ScannedCount)
		var page []domain.Item
		if err := attributevalue.UnmarshalListOfMaps(response.Items, &page); err != nil {
			return nil, "", err
		}
		for _, item := range page {
			if keep(item) {
				unread = append(unread, item)
			}
		}
		input.ExclusiveStartKey = response.LastEvaluatedKey
		if len(input.ExclusiveStartKey) == 0 {
			break
		}
	}
	slices.SortFunc(unread, func(a, b domain.Item) int { return strings.Compare(b.SK, a.SK) })
	items := []domain.Item{}
	seenItemIDs := make(map[string]bool)
	for _, item := range unread {
		if seenItemIDs[item.ItemID] {
			continue
		}
		seenItemIDs[item.ItemID] = true
		if after != "" && item.SK >= after {
			continue
		}
		if len(items) == limit {
			last := items[limit-1]
			next, err := encodeCursor(key(last.PK, last.SK))
			return items, next, err
		}
		items = append(items, item)
	}
	return items, "", nil
}

// LoadReadMarkers loads the current live Read markers.
func (s *Store) LoadReadMarkers(ctx context.Context, userID string) (map[string]bool, error) {
	return s.readItemIDs(ctx, userID)
}

// ReadVersion returns how many SetRead calls have attempted to change the
// user's Read markers; 0 before the first. Read it before LoadReadMarkers: markers loaded
// after a version can only be newer than it, never older.
func (s *Store) ReadVersion(ctx context.Context, userID string) (int64, error) {
	return s.version(ctx, userID, domain.ReadVersionSK)
}

// FeedbackVersion returns how many SetSignal and SetHeart calls have
// attempted to change the user's feedback; 0 before the first. Read it before the Items it labels:
// Items loaded after a version can only be newer than it, never older.
func (s *Store) FeedbackVersion(ctx context.Context, userID string) (int64, error) {
	return s.version(ctx, userID, domain.FeedbackVersionSK)
}

// readItemIDs loads the compact read-marker keyspace once so an unread request
// can scan through an all-read live window without a BatchGet for every page.
func (s *Store) readItemIDs(ctx context.Context, userID string) (map[string]bool, error) {
	read := make(map[string]bool)
	var start map[string]types.AttributeValue
	for {
		response, err := s.db.Query(ctx, &dynamodb.QueryInput{
			TableName:              aws.String(s.table),
			KeyConditionExpression: aws.String("PK = :pk AND begins_with(SK, :prefix)"),
			FilterExpression:       aws.String("#ttl > :now"),
			ProjectionExpression:   aws.String("SK"),
			// A Read just written on another API instance must be visible.
			ConsistentRead: aws.Bool(true),
			ExpressionAttributeNames: map[string]string{
				"#ttl": "ttl",
			},
			ExpressionAttributeValues: map[string]types.AttributeValue{
				":pk":     &types.AttributeValueMemberS{Value: domain.UserPK(userID)},
				":prefix": &types.AttributeValueMemberS{Value: "R#"},
				":now":    &types.AttributeValueMemberN{Value: strconv.FormatInt(time.Now().Unix(), 10)},
			},
			ExclusiveStartKey: start,
		})
		if err != nil {
			return nil, err
		}
		for _, row := range response.Items {
			value, ok := row["SK"].(*types.AttributeValueMemberS)
			if !ok || !strings.HasPrefix(value.Value, "R#") {
				continue
			}
			read[strings.TrimPrefix(value.Value, "R#")] = true
		}
		start = response.LastEvaluatedKey
		if len(start) == 0 {
			return read, nil
		}
	}
}

// CreateCluster leaves an existing cluster and its members untouched.
func (s *Store) CreateCluster(ctx context.Context, cluster domain.Cluster) (bool, error) {
	if cluster.PK == "" || cluster.SK == "" || cluster.StoryID == "" || len(cluster.MemberIDs) == 0 {
		return false, errors.New("cluster key, ID, and members are required")
	}
	encoded, err := attributevalue.MarshalMap(cluster)
	if err != nil {
		return false, err
	}
	_, err = s.db.PutItem(ctx, &dynamodb.PutItemInput{
		TableName: aws.String(s.table), Item: encoded, ConditionExpression: aws.String("attribute_not_exists(PK)"),
	})
	return unlessChanged(err)
}

// Cluster returns the Cluster with clusterID, or the one it was merged into.
func (s *Store) Cluster(ctx context.Context, userID, clusterID string) (domain.Cluster, error) {
	for range maxClusterMerges {
		response, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{
			TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.ClusterSK(clusterID)), ConsistentRead: aws.Bool(true),
		})
		if err != nil {
			return domain.Cluster{}, err
		}
		if len(response.Item) == 0 {
			return domain.Cluster{}, ErrNotFound
		}
		var row domain.Cluster
		if err := attributevalue.UnmarshalMap(response.Item, &row); err != nil {
			return domain.Cluster{}, err
		}
		if row.MergedInto == "" {
			return row, nil
		}
		clusterID = row.MergedInto
	}
	return domain.Cluster{}, fmt.Errorf("Cluster %s was merged more than %d times", clusterID, maxClusterMerges)
}

func (s *Store) Clusters(ctx context.Context, userID string) ([]domain.Cluster, error) {
	rows := []domain.Cluster{}
	var start map[string]types.AttributeValue
	for {
		response, err := s.db.Query(ctx, &dynamodb.QueryInput{
			TableName: aws.String(s.table), KeyConditionExpression: aws.String("PK = :pk AND begins_with(SK, :prefix)"),
			FilterExpression: aws.String("#ttl > :now"), ExpressionAttributeNames: map[string]string{"#ttl": "ttl"},
			ExpressionAttributeValues: map[string]types.AttributeValue{
				":pk": &types.AttributeValueMemberS{Value: domain.UserPK(userID)}, ":prefix": &types.AttributeValueMemberS{Value: "T#"},
				":now": &types.AttributeValueMemberN{Value: strconv.FormatInt(time.Now().Unix(), 10)},
			},
			ExclusiveStartKey: start,
		})
		if err != nil {
			return nil, err
		}
		var page []domain.Cluster
		if err := attributevalue.UnmarshalListOfMaps(response.Items, &page); err != nil {
			return nil, err
		}
		rows = append(rows, page...)
		start = response.LastEvaluatedKey
		if len(start) == 0 {
			return rows, nil
		}
	}
}

// SetItemCluster names clusterID on item, or no Cluster when it is empty. It
// reports false, and writes nothing, if item is gone or names another Cluster
// than when it was read: another worker has then placed it.
func (s *Store) SetItemCluster(ctx context.Context, item domain.Item, clusterID string) (bool, error) {
	if item.PK == "" || item.SK == "" || item.ItemID == "" {
		return false, errors.New("item key and ID are required")
	}
	name := s.nameCluster(item, clusterID)
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: name.TableName, Key: name.Key, UpdateExpression: name.UpdateExpression,
		ConditionExpression: name.ConditionExpression, ExpressionAttributeValues: name.ExpressionAttributeValues,
	})
	return unlessChanged(err)
}

// ReplaceCluster stores cluster over read, the row it was made from, and
// reports false if that row has changed since.
func (s *Store) ReplaceCluster(ctx context.Context, read, cluster domain.Cluster) (bool, error) {
	if cluster.PK == "" || cluster.SK == "" || cluster.StoryID == "" || len(cluster.MemberIDs) == 0 {
		return false, errors.New("cluster key, ID, and members are required")
	}
	encoded, err := attributevalue.MarshalMap(cluster)
	if err != nil {
		return false, err
	}
	_, err = s.db.PutItem(ctx, &dynamodb.PutItemInput{
		TableName: aws.String(s.table), Item: encoded, ConditionExpression: aws.String("updated_at = :read"),
		ExpressionAttributeValues: map[string]types.AttributeValue{":read": &types.AttributeValueMemberS{Value: read.UpdatedAt}},
	})
	return unlessChanged(err)
}

// DeleteCluster deletes read, and reports false if its row has changed since.
func (s *Store) DeleteCluster(ctx context.Context, read domain.Cluster) (bool, error) {
	_, err := s.db.DeleteItem(ctx, &dynamodb.DeleteItemInput{
		TableName: aws.String(s.table), Key: key(read.PK, read.SK), ConditionExpression: aws.String("updated_at = :read"),
		ExpressionAttributeValues: map[string]types.AttributeValue{":read": &types.AttributeValueMemberS{Value: read.UpdatedAt}},
	})
	return unlessChanged(err)
}

// unlessChanged turns a failed condition into false.
func unlessChanged(err error) (bool, error) {
	var conditional *types.ConditionalCheckFailedException
	if errors.As(err, &conditional) {
		return false, nil
	}
	return err == nil, err
}

func (s *Store) LiveItems(ctx context.Context, userID string) ([]domain.Item, error) {
	items := []domain.Item{}
	var start map[string]types.AttributeValue
	for {
		response, err := s.db.Query(ctx, &dynamodb.QueryInput{
			TableName:                aws.String(s.table),
			KeyConditionExpression:   aws.String("PK = :pk AND begins_with(SK, :prefix)"),
			FilterExpression:         aws.String("#ttl > :now"),
			ExpressionAttributeNames: map[string]string{"#ttl": "ttl"},
			ExpressionAttributeValues: map[string]types.AttributeValue{
				":pk":     &types.AttributeValueMemberS{Value: domain.UserPK(userID)},
				":prefix": &types.AttributeValueMemberS{Value: "I#"},
				":now":    &types.AttributeValueMemberN{Value: strconv.FormatInt(time.Now().Unix(), 10)},
			},
			ExclusiveStartKey: start,
		})
		if err != nil {
			return nil, err
		}
		var page []domain.Item
		if err := attributevalue.UnmarshalListOfMaps(response.Items, &page); err != nil {
			return nil, err
		}
		items = append(items, page...)
		start = response.LastEvaluatedKey
		if len(start) == 0 {
			return items, nil
		}
	}
}

// ArchiveItems returns every permanent archive row for schema backfills and
// vector indexing. It intentionally has no public cursor or page-size cap.
func (s *Store) ArchiveItems(ctx context.Context, userID string) ([]domain.Item, error) {
	items := []domain.Item{}
	var start map[string]types.AttributeValue
	for {
		response, err := s.db.Query(ctx, &dynamodb.QueryInput{
			TableName: aws.String(s.table), KeyConditionExpression: aws.String("PK = :pk AND begins_with(SK, :prefix)"),
			ExpressionAttributeValues: map[string]types.AttributeValue{
				":pk": &types.AttributeValueMemberS{Value: domain.UserPK(userID)}, ":prefix": &types.AttributeValueMemberS{Value: "A#"},
			},
			ExclusiveStartKey: start, ScanIndexForward: aws.Bool(false),
		})
		if err != nil {
			return nil, err
		}
		var page []domain.Item
		if err := attributevalue.UnmarshalListOfMaps(response.Items, &page); err != nil {
			return nil, err
		}
		items = append(items, page...)
		start = response.LastEvaluatedKey
		if len(start) == 0 {
			return items, nil
		}
	}
}

// UpdateSearchText rewrites only the derived search attribute, preserving all
// mutable item state accumulated since ingest.
func (s *Store) UpdateSearchText(ctx context.Context, item domain.Item) error {
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(item.PK, item.SK),
		UpdateExpression:    aws.String("SET search_text = :search"),
		ConditionExpression: aws.String("attribute_exists(PK) AND item_id = :item"),
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":search": &types.AttributeValueMemberS{Value: domain.DeriveSearchText(item.Title, item.Summary)},
			":item":   &types.AttributeValueMemberS{Value: item.ItemID},
		},
	})
	return err
}

// UpdateItemPresentation rewrites only the connector, Feed title, favicon,
// Feed URL and Feed Tags an Item carries, so a backfill can freeze what its
// Feed lent it before the Feed is removed (ADR 0009) without touching read,
// Keep or rank state.
func (s *Store) UpdateItemPresentation(ctx context.Context, item domain.Item) error {
	names := map[string]string{}
	values := map[string]types.AttributeValue{":item": &types.AttributeValueMemberS{Value: item.ItemID}}
	sets, removes := []string{}, []string{}
	text := func(value string) types.AttributeValue {
		if value == "" {
			return nil
		}
		return &types.AttributeValueMemberS{Value: value}
	}
	var tags types.AttributeValue
	if len(item.FeedTags) > 0 {
		tags = &types.AttributeValueMemberSS{Value: item.FeedTags}
	}
	for index, field := range []struct {
		name  string
		value types.AttributeValue
	}{
		{"connector", text(item.Connector)}, {"feed_title", text(item.FeedTitle)}, {"favicon_key", text(item.FaviconKey)},
		{"feed_url", text(item.FeedURL)}, {"feed_tags", tags},
	} {
		alias := fmt.Sprintf("#presentation%d", index)
		names[alias] = field.name
		if field.value == nil {
			removes = append(removes, alias)
			continue
		}
		placeholder := fmt.Sprintf(":presentation%d", index)
		values[placeholder] = field.value
		sets = append(sets, alias+" = "+placeholder)
	}
	expression := ""
	if len(sets) > 0 {
		expression = "SET " + strings.Join(sets, ", ")
	}
	if len(removes) > 0 {
		expression += " REMOVE " + strings.Join(removes, ", ")
	}
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(item.PK, item.SK),
		UpdateExpression:         aws.String(strings.TrimSpace(expression)),
		ConditionExpression:      aws.String("attribute_exists(PK) AND item_id = :item"),
		ExpressionAttributeNames: names, ExpressionAttributeValues: values,
	})
	return err
}

// UpdateMediaVariants changes only the media dimensions and responsive asset
// manifest so a backfill cannot overwrite mutable read, heart, or rank state.
func (s *Store) UpdateMediaVariants(ctx context.Context, item domain.Item, variants []domain.MediaVariant, width, height int) error {
	encoded, err := attributevalue.Marshal(variants)
	if err != nil {
		return err
	}
	_, err = s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(item.PK, item.SK),
		UpdateExpression:    aws.String("SET media_variants = :variants, media_w = :width, media_h = :height"),
		ConditionExpression: aws.String("attribute_exists(PK) AND item_id = :item"),
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":variants": encoded,
			":width":    &types.AttributeValueMemberN{Value: strconv.Itoa(width)},
			":height":   &types.AttributeValueMemberN{Value: strconv.Itoa(height)},
			":item":     &types.AttributeValueMemberS{Value: item.ItemID},
		},
	})
	return err
}

// SearchItems page-fills after DynamoDB applies the multi-term contains
// post-filter and feed filtering (nil allows all feeds). Results retain partition order (newest publication/heart first).
// Live results take their Read state from snapshot, as ResolveRead does.
func (s *Store) SearchItems(ctx context.Context, userID, prefix string, terms []string, limit int, allowedFeedIDs, snapshot map[string]bool) ([]domain.Item, error) {
	if prefix != "I#" && prefix != "A#" {
		return nil, errors.New("search prefix must be I# or A#")
	}
	if limit < 1 || limit > 30 {
		limit = 30
	}
	values := map[string]types.AttributeValue{
		":pk": &types.AttributeValueMemberS{Value: domain.UserPK(userID)}, ":prefix": &types.AttributeValueMemberS{Value: prefix},
	}
	filters := make([]string, 0, len(terms)+1)
	for i, term := range terms {
		key := fmt.Sprintf(":term%d", i)
		values[key] = &types.AttributeValueMemberS{Value: term}
		filters = append(filters, "contains(search_text, "+key+")")
	}
	if prefix == "I#" {
		values[":now"] = &types.AttributeValueMemberN{Value: strconv.FormatInt(time.Now().Unix(), 10)}
		filters = append(filters, "#ttl > :now")
	}
	input := &dynamodb.QueryInput{
		TableName: aws.String(s.table), KeyConditionExpression: aws.String("PK = :pk AND begins_with(SK, :prefix)"),
		FilterExpression: aws.String(strings.Join(filters, " AND ")), ExpressionAttributeValues: values,
		ScanIndexForward: aws.Bool(false), Limit: aws.Int32(100),
	}
	if prefix == "I#" {
		input.ExpressionAttributeNames = map[string]string{"#ttl": "ttl"}
	}
	items := []domain.Item{}
	seen := make(map[string]bool)
	for len(items) < limit {
		response, err := s.db.Query(ctx, input)
		if err != nil {
			return nil, err
		}
		var page []domain.Item
		if err := attributevalue.UnmarshalListOfMaps(response.Items, &page); err != nil {
			return nil, err
		}
		for _, item := range page {
			if seen[item.ItemID] || (allowedFeedIDs != nil && !allowedFeedIDs[item.FeedID]) {
				continue
			}
			seen[item.ItemID] = true
			if prefix == "A#" {
				item.ArchiveSK, item.Hearted, item.Archived, item.Read = item.SK, true, true, false
			}
			items = append(items, item)
			if len(items) == limit {
				break
			}
		}
		input.ExclusiveStartKey = response.LastEvaluatedKey
		if len(input.ExclusiveStartKey) == 0 {
			break
		}
	}
	if prefix == "I#" {
		if err := s.ResolveRead(ctx, userID, items, snapshot); err != nil {
			return nil, err
		}
	}
	return items, nil
}

// ResolveItemIDs returns currently searchable rows in the requested order.
// Live rows win while they exist; once their TTL passes, the permanent archive
// copy resolves through its permanent identity or a legacy archive_sk pointer.
// Missing identities and deleted pointers are absent; this path never scans
// live or archive partitions to recover legacy rows.
func (s *Store) ResolveItemIDs(ctx context.Context, userID string, ids []string, snapshot map[string]bool) ([]domain.Item, error) {
	return s.resolveItemIDs(ctx, userID, ids, false, snapshot)
}

// ResolveItemIDsConsistent is ResolveItemIDs with the Item rows, and so
// their Keep state, read strongly consistent. Ingestion selects candidates
// with it, and Stories, cached under a FEEDBACK_VERSION read before them,
// render with it (ADR 0007). A nil snapshot resolves Read from R# rows.
func (s *Store) ResolveItemIDsConsistent(ctx context.Context, userID string, ids []string, snapshot map[string]bool) ([]domain.Item, error) {
	return s.resolveItemIDs(ctx, userID, ids, true, snapshot)
}

func (s *Store) resolveItemIDs(ctx context.Context, userID string, ids []string, consistent bool, snapshot map[string]bool) ([]domain.Item, error) {
	if len(ids) == 0 {
		return []domain.Item{}, nil
	}
	orderedIDs := make([]string, 0, len(ids))
	requested := make(map[string]bool, len(ids))
	for _, id := range ids {
		if requested[id] {
			continue
		}
		requested[id] = true
		orderedIDs = append(orderedIDs, id)
	}
	live, archiveKeys, err := s.resolveLiveItemIDs(ctx, userID, orderedIDs, consistent, false)
	if err != nil {
		return nil, err
	}
	archive := make(map[string]domain.Item)
	archivedRows, err := s.batchGetRowsWithConsistency(ctx, archiveKeys, consistent)
	if err != nil {
		return nil, err
	}
	for _, row := range archivedRows {
		var item domain.Item
		if err := attributevalue.UnmarshalMap(row, &item); err != nil {
			return nil, err
		}
		if requested[item.ItemID] && strings.HasPrefix(item.SK, "A#") {
			item.ArchiveSK, item.Hearted, item.Archived, item.Read = item.SK, true, true, false
			archive[item.ItemID] = item
		}
	}
	result := make([]domain.Item, 0, len(orderedIDs))
	for _, id := range orderedIDs {
		if item, ok := live[id]; ok {
			result = append(result, item)
		} else if item, ok := archive[id]; ok {
			result = append(result, item)
		}
	}
	window := make([]domain.Item, 0, len(result))
	windowIndexes := make([]int, 0, len(result))
	for index := range result {
		if strings.HasPrefix(result[index].SK, "I#") {
			window = append(window, result[index])
			windowIndexes = append(windowIndexes, index)
		}
	}
	if err := s.ResolveRead(ctx, userID, window, snapshot); err != nil {
		return nil, err
	}
	for index, resultIndex := range windowIndexes {
		result[resultIndex].Read = window[index].Read
	}
	return result, nil
}

func (s *Store) resolveLiveItemIDs(ctx context.Context, userID string, ids []string, consistent, legacy bool) (map[string]domain.Item, []map[string]types.AttributeValue, error) {
	pk := domain.UserPK(userID)
	identityKeys := make([]map[string]types.AttributeValue, 0, len(ids))
	for _, id := range ids {
		identityKeys = append(identityKeys, key(pk, domain.ItemIdentitySK(id)))
	}
	rows, err := s.batchGetRowsWithConsistency(ctx, identityKeys, consistent)
	if err != nil {
		return nil, nil, err
	}
	identities := make(map[string]domain.ItemIdentity, len(rows))
	for _, row := range rows {
		var identity domain.ItemIdentity
		if err := attributevalue.UnmarshalMap(row, &identity); err != nil {
			return nil, nil, err
		}
		identities[strings.TrimPrefix(identity.SK, "D#")] = identity
	}

	now := time.Now().Unix()
	archivePointers := make(map[string]string)
	liveKeys := make([]map[string]types.AttributeValue, 0, len(identities))
	for _, id := range ids {
		identity, ok := identities[id]
		if !ok {
			continue
		}
		if strings.HasPrefix(identity.ItemSK, "A#") {
			archivePointers[id] = identity.ItemSK
			identity.ItemSK, identity.TTL = identity.LiveSK, identity.LiveTTL
			identities[id] = identity
			if identity.TTL <= now {
				continue
			}
		}
		if strings.HasPrefix(identity.ItemSK, "I#") {
			liveKeys = append(liveKeys, key(pk, identity.ItemSK))
		}
	}
	liveRows, err := s.batchGetRowsWithConsistency(ctx, liveKeys, consistent)
	if err != nil {
		return nil, nil, err
	}
	live := make(map[string]domain.Item, len(liveRows))
	for _, row := range liveRows {
		var item domain.Item
		if err := attributevalue.UnmarshalMap(row, &item); err != nil {
			return nil, nil, err
		}
		identity, ok := identities[item.ItemID]
		if ok && identity.ItemSK == item.SK {
			if identity.TTL > now && domain.Live(item, now) {
				live[item.ItemID] = item
			} else if strings.HasPrefix(item.ArchiveSK, "A#") {
				archivePointers[item.ItemID] = item.ArchiveSK
			}
		}
	}
	archiveKeys := make([]map[string]types.AttributeValue, 0, len(archivePointers))
	for id, archiveSK := range archivePointers {
		if _, ok := live[id]; !ok {
			archiveKeys = append(archiveKeys, key(pk, archiveSK))
		}
	}

	if legacy {
		missing := make(map[string]bool)
		for _, id := range ids {
			if _, ok := identities[id]; !ok {
				missing[id] = true
			}
		}
		if err := s.resolveLegacyReadItems(ctx, userID, missing, live, now); err != nil {
			return nil, nil, err
		}
	}
	return live, archiveKeys, nil
}

// Legacy Items can still appear in the grid before their identity backfill.
// Read writes use this only when LEGACY_READ_FALLBACK is explicitly enabled.
// Absent identities also include TTL-deleted Items, so this must stay off after
// the identity backfill. Existing terminal/Archive identities remain authoritative.
// Missing/expired IDs are no-ops.
func (s *Store) resolveLegacyReadItems(ctx context.Context, userID string, missing map[string]bool, live map[string]domain.Item, now int64) error {
	if len(missing) == 0 {
		return nil
	}
	input := &dynamodb.QueryInput{
		TableName: aws.String(s.table), ConsistentRead: aws.Bool(true),
		KeyConditionExpression:    aws.String("PK = :pk AND begins_with(SK, :prefix)"),
		ExpressionAttributeValues: map[string]types.AttributeValue{":pk": &types.AttributeValueMemberS{Value: domain.UserPK(userID)}, ":prefix": &types.AttributeValueMemberS{Value: "I#"}},
		ProjectionExpression:      aws.String("SK, item_id, #ttl"), ExpressionAttributeNames: map[string]string{"#ttl": "ttl"},
	}
	for {
		page, err := s.db.Query(ctx, input)
		if err != nil {
			return err
		}
		for _, row := range page.Items {
			var item domain.Item
			if err := attributevalue.UnmarshalMap(row, &item); err != nil {
				return err
			}
			if missing[item.ItemID] && domain.Live(item, now) {
				live[item.ItemID] = item
				delete(missing, item.ItemID)
			}
		}
		if len(missing) == 0 || len(page.LastEvaluatedKey) == 0 {
			return nil
		}
		input.ExclusiveStartKey = page.LastEvaluatedKey
	}
}

func (s *Store) batchGetRows(ctx context.Context, keys []map[string]types.AttributeValue) ([]map[string]types.AttributeValue, error) {
	return s.batchGetRowsWithConsistency(ctx, keys, false)
}

func (s *Store) batchGetRowsWithConsistency(ctx context.Context, keys []map[string]types.AttributeValue, consistent bool) ([]map[string]types.AttributeValue, error) {
	rows := make([]map[string]types.AttributeValue, 0, len(keys))
	err := s.batchGet(ctx, keys, types.KeysAndAttributes{ConsistentRead: aws.Bool(consistent)}, "item", func(row map[string]types.AttributeValue) error {
		rows = append(rows, row)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return rows, nil
}

// batchGet reads keys in BatchGetItem chunks shaped like shape, passing every
// returned row to visit, and retries unprocessed keys with backoff. Unprocessed
// keys are not SDK errors, so nothing else backs off, and retrying at once
// keeps hitting the same hot partition.
func (s *Store) batchGet(ctx context.Context, keys []map[string]types.AttributeValue, shape types.KeysAndAttributes, lookups string, visit func(map[string]types.AttributeValue) error) error {
	for offset := 0; offset < len(keys); offset += 100 {
		pending := keys[offset:min(offset+100, len(keys))]
		for attempt := 0; len(pending) > 0 && attempt < 8; attempt++ {
			if attempt > 0 {
				backoff := min(50*time.Millisecond<<(attempt-1), 2*time.Second)
				if err := s.sleep(ctx, backoff+time.Duration(rand.Int64N(int64(backoff)))); err != nil {
					return err
				}
			}
			chunk := shape
			chunk.Keys = pending
			response, err := s.db.BatchGetItem(ctx, &dynamodb.BatchGetItemInput{RequestItems: map[string]types.KeysAndAttributes{s.table: chunk}})
			if err != nil {
				return err
			}
			for _, row := range response.Responses[s.table] {
				if err := visit(row); err != nil {
					return err
				}
			}
			pending = response.UnprocessedKeys[s.table].Keys
		}
		if len(pending) > 0 {
			return fmt.Errorf("%d %s lookups were throttled", len(pending), lookups)
		}
	}
	return nil
}

func (s *Store) UserIDs(ctx context.Context) ([]string, error) {
	seen := make(map[string]bool)
	users := []string{}
	// FEED covers profiles created before the USER index marker was deployed.
	for _, indexPK := range []string{userIndexPK, feedIndexPK} {
		var start map[string]types.AttributeValue
		for {
			response, err := s.db.Query(ctx, &dynamodb.QueryInput{
				TableName: aws.String(s.table), IndexName: aws.String("by-next-fetch"),
				KeyConditionExpression:    aws.String("gsi1pk = :index"),
				ExpressionAttributeValues: map[string]types.AttributeValue{":index": &types.AttributeValueMemberS{Value: indexPK}},
				ProjectionExpression:      aws.String("PK"), ExclusiveStartKey: start,
			})
			if err != nil {
				return nil, err
			}
			for _, item := range response.Items {
				pk, ok := item["PK"].(*types.AttributeValueMemberS)
				if !ok || !strings.HasPrefix(pk.Value, "U#") {
					continue
				}
				userID := strings.TrimPrefix(pk.Value, "U#")
				if !seen[userID] {
					seen[userID] = true
					users = append(users, userID)
				}
			}
			start = response.LastEvaluatedKey
			if len(start) == 0 {
				break
			}
		}
	}
	return users, nil
}

const rankingUpdateConcurrency = 8

// UpdateItemRankings persists only attributes derived by rescore. Item rows
// also carry migration and archive state that may change independently, so a
// full replacement can erase vectors or race with another item action.
func (s *Store) UpdateItemRankings(ctx context.Context, items []domain.Item) error {
	if len(items) == 0 {
		return nil
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	jobs := make(chan domain.Item)
	var workers sync.WaitGroup
	var firstErr error
	var firstErrOnce sync.Once
	for range min(rankingUpdateConcurrency, len(items)) {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for item := range jobs {
				if err := s.updateItemRanking(ctx, item); err != nil {
					firstErrOnce.Do(func() {
						firstErr = err
						cancel()
					})
					return
				}
			}
		}()
	}

sendItems:
	for _, item := range items {
		select {
		case jobs <- item:
		case <-ctx.Done():
			break sendItems
		}
	}
	close(jobs)
	workers.Wait()
	if firstErr != nil {
		return firstErr
	}
	return ctx.Err()
}

func (s *Store) updateItemRanking(ctx context.Context, item domain.Item) error {
	scoreValue, err := attributevalue.Marshal(item.Score)
	if err != nil {
		return fmt.Errorf("marshal score for %s: %w", item.ItemID, err)
	}
	sizeValue, err := attributevalue.Marshal(item.Size)
	if err != nil {
		return fmt.Errorf("marshal size for %s: %w", item.ItemID, err)
	}
	names := map[string]string{"#score": "score", "#size": "size", "#why": "why"}
	values := map[string]types.AttributeValue{":score": scoreValue, ":size": sizeValue}
	expression := "SET #score = :score, #size = :size REMOVE #why"
	if item.Why != nil {
		whyValue, marshalErr := attributevalue.Marshal(item.Why)
		if marshalErr != nil {
			return fmt.Errorf("marshal why for %s: %w", item.ItemID, marshalErr)
		}
		values[":why"] = whyValue
		expression = "SET #score = :score, #size = :size, #why = :why"
	}
	input := &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(item.PK, item.SK),
		UpdateExpression: aws.String(expression), ConditionExpression: aws.String("attribute_exists(PK)"),
		ExpressionAttributeNames: names, ExpressionAttributeValues: values,
	}
	for attempt := 0; attempt < 4; attempt++ {
		_, err = s.db.UpdateItem(ctx, input)
		var conditional *types.ConditionalCheckFailedException
		if err == nil || errors.As(err, &conditional) {
			return nil
		}
		var apiErr smithy.APIError
		if attempt == 3 || !errors.As(err, &apiErr) ||
			(apiErr.ErrorCode() != "ProvisionedThroughputExceededException" && apiErr.ErrorCode() != "ThrottlingException") {
			break
		}
		// The SDK has already exhausted its retries. Give the index seconds
		// to recover, with jitter so workers do not retry in lockstep.
		backoff := time.Second << attempt
		if sleepErr := s.sleep(ctx, backoff+time.Duration(rand.Int64N(int64(backoff)))); sleepErr != nil {
			return fmt.Errorf("wait to update ranking for %s: %w", item.ItemID, sleepErr)
		}
	}
	return fmt.Errorf("update ranking for %s: %w", item.ItemID, err)
}

func (s *Store) StartReplay(ctx context.Context, userID, version string, at time.Time) error {
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), "MODEL"),
		UpdateExpression: aws.String("SET replay_ts = :now, replay_version = :version"),
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":now":     &types.AttributeValueMemberS{Value: domain.Timestamp(at)},
			":version": &types.AttributeValueMemberS{Value: version},
		},
	})
	return err
}

func (s *Store) UpdateSignalEmbedding(ctx context.Context, userID, itemID string, vector []byte, version string) error {
	return s.updateStoredEmbedding(ctx, userID, domain.SignalSK(itemID), vector, version)
}

func (s *Store) UpdateBehaviourEmbedding(ctx context.Context, userID, itemID string, vector []byte, version string) error {
	return s.updateStoredEmbedding(ctx, userID, domain.BehaviourSK(itemID), vector, version)
}

func (s *Store) UpdateSignalImageEmbedding(ctx context.Context, userID, itemID string, vector []byte, version string) error {
	return s.updateStoredImageEmbedding(ctx, userID, domain.SignalSK(itemID), vector, version)
}

func (s *Store) UpdateBehaviourImageEmbedding(ctx context.Context, userID, itemID string, vector []byte, version string) error {
	return s.updateStoredImageEmbedding(ctx, userID, domain.BehaviourSK(itemID), vector, version)
}

func (s *Store) updateStoredEmbedding(ctx context.Context, userID, sk string, vector []byte, version string) error {
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), sk),
		UpdateExpression:         aws.String("SET #vector = :vector, model_version = :version"),
		ConditionExpression:      aws.String("attribute_exists(PK)"),
		ExpressionAttributeNames: map[string]string{"#vector": "vector"},
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":vector":  &types.AttributeValueMemberB{Value: vector},
			":version": &types.AttributeValueMemberS{Value: version},
		},
	})
	var conditional *types.ConditionalCheckFailedException
	if errors.As(err, &conditional) {
		return nil
	}
	return err
}

func (s *Store) updateStoredImageEmbedding(ctx context.Context, userID, sk string, vector []byte, version string) error {
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), sk),
		UpdateExpression:    aws.String("SET image_vector = :vector, image_model_version = :version"),
		ConditionExpression: aws.String("attribute_exists(PK)"),
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":vector":  &types.AttributeValueMemberB{Value: vector},
			":version": &types.AttributeValueMemberS{Value: version},
		},
	})
	var conditional *types.ConditionalCheckFailedException
	if errors.As(err, &conditional) {
		return nil
	}
	return err
}

func itemPageKey(item map[string]types.AttributeValue, order domain.Order) map[string]types.AttributeValue {
	result := map[string]types.AttributeValue{"PK": item["PK"], "SK": item["SK"]}
	if order == domain.OrderInterest {
		result["score"] = item["score"]
	}
	return result
}

// Item resolves live items with point reads and returns ErrNotFound for missing identities.
func (s *Store) Item(ctx context.Context, userID, itemID string) (domain.Item, error) {
	return s.item(ctx, userID, itemID)
}

// ItemByIdentity is an alias for Item; missing identities return ErrNotFound.
func (s *Store) ItemByIdentity(ctx context.Context, userID, itemID string) (domain.Item, error) {
	return s.Item(ctx, userID, itemID)
}

func (s *Store) item(ctx context.Context, userID, itemID string) (domain.Item, error) {
	now := time.Now().Unix()
	response, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.ItemIdentitySK(itemID)), ConsistentRead: aws.Bool(true),
	})
	if err != nil {
		return domain.Item{}, err
	}
	if len(response.Item) == 0 {
		return domain.Item{}, ErrNotFound
	}
	var identity domain.ItemIdentity
	if err := attributevalue.UnmarshalMap(response.Item, &identity); err != nil {
		return domain.Item{}, err
	}
	if strings.HasPrefix(identity.ItemSK, "A#") {
		identity.ItemSK, identity.TTL = identity.LiveSK, identity.LiveTTL
	}
	if identity.TTL <= now || !strings.HasPrefix(identity.ItemSK, "I#") {
		return domain.Item{}, ErrNotFound
	}
	response, err = s.db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), identity.ItemSK), ConsistentRead: aws.Bool(true),
	})
	if err != nil {
		return domain.Item{}, err
	}
	if len(response.Item) == 0 {
		return domain.Item{}, ErrNotFound
	}
	var item domain.Item
	if err := attributevalue.UnmarshalMap(response.Item, &item); err != nil {
		return domain.Item{}, err
	}
	if item.ItemID != itemID || !domain.Live(item, now) {
		return domain.Item{}, ErrNotFound
	}
	return s.loadItemVector(ctx, item, now)
}

func (s *Store) loadItemVector(ctx context.Context, item domain.Item, now int64) (domain.Item, error) {
	response, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(s.table), Key: key(item.PK, domain.ItemVectorSK(item.ItemID)), ConsistentRead: aws.Bool(true),
	})
	if err != nil {
		return domain.Item{}, err
	}
	if len(response.Item) == 0 {
		return item, nil
	}
	var stored domain.ItemVector
	if err := attributevalue.UnmarshalMap(response.Item, &stored); err != nil {
		return domain.Item{}, err
	}
	if stored.TTL == 0 || stored.TTL > now {
		item.Vector = stored.Vector
		item.ImageVector = stored.ImageVector
		item.ImageModelVersion = stored.ImageModelVersion
	}
	return item, nil
}

// LoadItemVectors batch-loads vectors for bulk targeted work such as rescore.
// A missing V# row leaves any legacy in-row vector intact during migration.
func (s *Store) LoadItemVectors(ctx context.Context, userID string, items []domain.Item) error {
	pk := domain.UserPK(userID)
	keys := make([]map[string]types.AttributeValue, 0, len(items))
	seen := make(map[string]bool, len(items))
	for _, item := range items {
		if seen[item.ItemID] {
			continue
		}
		seen[item.ItemID] = true
		keys = append(keys, key(pk, domain.ItemVectorSK(item.ItemID)))
	}
	// Every V# row shares the user's partition, so strong reads of a full
	// rescore throttle it. A vector written in the last second can wait a day.
	rows, err := s.batchGetRows(ctx, keys)
	if err != nil {
		return err
	}
	vectors := make(map[string]domain.ItemVector, len(rows))
	now := time.Now().Unix()
	for _, row := range rows {
		var stored domain.ItemVector
		if err := attributevalue.UnmarshalMap(row, &stored); err != nil {
			return err
		}
		if stored.TTL == 0 || stored.TTL > now {
			vectors[strings.TrimPrefix(stored.SK, "V#")] = stored
		}
	}
	for index := range items {
		if vector, ok := vectors[items[index].ItemID]; ok {
			items[index].Vector = vector.Vector
			items[index].ImageVector = vector.ImageVector
			items[index].ImageModelVersion = vector.ImageModelVersion
		}
	}
	return nil
}

// PutItemVectorIfAbsent creates the split vector row used by targeted item
// reads. An unexpired row wins over a migration write so replay and ingest can
// safely run at the same time as a backfill.
func (s *Store) PutItemVectorIfAbsent(ctx context.Context, userID, itemID string, vector []byte, ttl int64) (bool, error) {
	if userID == "" || itemID == "" || len(vector) == 0 || ttl == 0 {
		return false, errors.New("item vector identity, data, and ttl are required")
	}
	encoded, err := attributevalue.MarshalMap(domain.ItemVector{
		PK: domain.UserPK(userID), SK: domain.ItemVectorSK(itemID), Vector: vector, TTL: ttl,
	})
	if err != nil {
		return false, err
	}
	_, err = s.db.PutItem(ctx, &dynamodb.PutItemInput{
		TableName: aws.String(s.table), Item: encoded,
		ConditionExpression:      aws.String("attribute_not_exists(PK) OR #ttl <= :now"),
		ExpressionAttributeNames: map[string]string{"#ttl": "ttl"},
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":now": &types.AttributeValueMemberN{Value: strconv.FormatInt(time.Now().Unix(), 10)},
		},
	})
	var conditional *types.ConditionalCheckFailedException
	if errors.As(err, &conditional) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// SetItemImageVector adds the independent image embedding to an existing V#
// row without modifying its text vector or creating a partial vector row.
func (s *Store) SetItemImageVector(ctx context.Context, userID, itemID string, vector []byte, version string) error {
	if userID == "" || itemID == "" || len(vector) == 0 || version == "" {
		return errors.New("item image vector identity, data, and version are required")
	}
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.ItemVectorSK(itemID)),
		UpdateExpression:    aws.String("SET image_vector = :vector, image_model_version = :version"),
		ConditionExpression: aws.String("attribute_exists(PK)"),
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":vector":  &types.AttributeValueMemberB{Value: vector},
			":version": &types.AttributeValueMemberS{Value: version},
		},
	})
	var conditional *types.ConditionalCheckFailedException
	if errors.As(err, &conditional) {
		return nil
	}
	return err
}

// Archives lists permanent copies newest-heart-first. Archive rows deliberately
// have no ttl attribute and do not resolve read state.
func (s *Store) Archives(ctx context.Context, userID, encodedCursor string, limit int) ([]domain.Item, string, error) {
	if limit < 1 || limit > 100 {
		limit = 100
	}
	start, err := decodeCursor(encodedCursor)
	if err != nil {
		return nil, "", err
	}
	if len(start) > 0 {
		pk, pkOK := start["PK"].(*types.AttributeValueMemberS)
		sk, skOK := start["SK"].(*types.AttributeValueMemberS)
		_, hasScore := start["score"]
		if !pkOK || pk.Value != domain.UserPK(userID) || !skOK || !strings.HasPrefix(sk.Value, "A#") || hasScore {
			return nil, "", ErrInvalidCursor
		}
	}
	response, err := s.db.Query(ctx, &dynamodb.QueryInput{
		TableName:                aws.String(s.table),
		KeyConditionExpression:   aws.String("PK = :pk AND begins_with(SK, :prefix)"),
		ProjectionExpression:     aws.String(listItemProjection.expression),
		ExpressionAttributeNames: listItemProjection.names,
		ExpressionAttributeValues: map[string]types.AttributeValue{
			":pk":     &types.AttributeValueMemberS{Value: domain.UserPK(userID)},
			":prefix": &types.AttributeValueMemberS{Value: "A#"},
		},
		ExclusiveStartKey: start,
		Limit:             aws.Int32(int32(limit)),
		ScanIndexForward:  aws.Bool(false),
	})
	if err != nil {
		return nil, "", err
	}
	items := []domain.Item{}
	if err := attributevalue.UnmarshalListOfMaps(response.Items, &items); err != nil {
		return nil, "", err
	}
	for i := range items {
		items[i].ArchiveSK = items[i].SK
		items[i].Hearted = true
		items[i].Archived = true
		items[i].Read = false
	}
	next, err := encodeCursor(response.LastEvaluatedKey)
	return items, next, err
}

// ArchiveItem resolves archive pointers using point reads; missing identities or pointers return ErrNotFound.
func (s *Store) ArchiveItem(ctx context.Context, userID, itemID string) (domain.Item, error) {
	item, err := s.Item(ctx, userID, itemID)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return domain.Item{}, err
	}
	if err == nil && item.ArchiveSK != "" {
		archive, archiveErr := s.archiveItemBySK(ctx, userID, item.ArchiveSK)
		if archiveErr == nil || !errors.Is(archiveErr, ErrNotFound) {
			return archive, archiveErr
		}
	}
	identityRow, identityErr := s.db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.ItemIdentitySK(itemID)), ConsistentRead: aws.Bool(true),
	})
	if identityErr != nil {
		return domain.Item{}, identityErr
	}
	var identity domain.ItemIdentity
	if err := attributevalue.UnmarshalMap(identityRow.Item, &identity); err != nil {
		return domain.Item{}, err
	}
	if strings.HasPrefix(identity.ItemSK, "A#") {
		return s.archiveItemBySK(ctx, userID, identity.ItemSK)
	}
	return domain.Item{}, ErrNotFound
}

func (s *Store) archiveItemBySK(ctx context.Context, userID, archiveSK string) (domain.Item, error) {
	response, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName:      aws.String(s.table),
		Key:            key(domain.UserPK(userID), archiveSK),
		ConsistentRead: aws.Bool(true),
	})
	if err != nil {
		return domain.Item{}, err
	}
	if len(response.Item) == 0 {
		return domain.Item{}, ErrNotFound
	}
	var item domain.Item
	if err := attributevalue.UnmarshalMap(response.Item, &item); err != nil {
		return domain.Item{}, err
	}
	item.ArchiveSK = item.SK
	item.Hearted = true
	item.Archived = true
	return item, nil
}

// SetHeart synchronously copies durable content and atomically changes the
// archive row, live item pointer, profile count, and implied ranking signal.
// It moves the user's FeedbackVersion once, as change describes.
func (s *Store) SetHeart(ctx context.Context, userID, itemID string, hearted bool) (string, int, error) {
	var archiveSK string
	var count int
	_, err := s.change(ctx, userID, domain.FeedbackVersionSK, func(s *Store) error {
		var err error
		archiveSK, count, err = s.setHeart(ctx, userID, itemID, hearted)
		return err
	})
	return archiveSK, count, err
}

func (s *Store) setHeart(ctx context.Context, userID, itemID string, hearted bool) (string, int, error) {
	if !hearted {
		return s.removeHeart(ctx, userID, itemID)
	}
	item, err := s.Item(ctx, userID, itemID)
	if errors.Is(err, ErrNotFound) {
		archive, archiveErr := s.ArchiveItem(ctx, userID, itemID)
		if archiveErr == nil {
			count, countErr := s.heartCount(ctx, userID)
			return archive.SK, count, countErr
		}
		return "", 0, archiveErr
	}
	if err != nil {
		return "", 0, err
	}
	if item.ArchiveSK != "" {
		count, countErr := s.heartCount(ctx, userID)
		return item.ArchiveSK, count, countErr
	}

	now := time.Now().UTC()
	archiveSK := domain.ArchiveSK(now, item.ItemID)
	archive := item
	archive.SK = archiveSK
	archive.TTL = 0
	archive.SearchText = domain.DeriveSearchText(item.Title, item.Summary)
	archive.ArchiveSK = ""
	archive.UnreadPK = ""
	archive.HeartedTS = domain.Timestamp(now)
	archive.Read = false
	archive.Signal = 0
	archive.Hearted = false

	archive.BodyKey = ""
	if item.HasBody {
		source := item.BodyKey
		if source == "" {
			source = BodyKey(userID, item.ItemID)
		}
		destination := ArchiveBodyKey(userID, item.ItemID)
		copied, copyErr := s.archiveBody(ctx, userID, item.ItemID, source, destination)
		if copyErr != nil {
			return "", 0, copyErr
		}
		archive.HasBody = copied
		if copied {
			archive.BodyKey = destination
		}
	} else {
		archive.HasBody = false
	}

	archive.MediaKey = ""
	archive.MediaVariants = nil
	if item.MediaKey != "" {
		destination := ArchiveMediaKey(userID, item.ItemID)
		copied, copyErr := s.copyContent(ctx, item.MediaKey, destination)
		if copyErr != nil {
			return "", 0, copyErr
		}
		if copied {
			archive.MediaKey = destination
			for _, variant := range item.MediaVariants {
				if variant.Key == item.MediaKey {
					archive.MediaVariants = append(archive.MediaVariants, domain.MediaVariant{Key: destination, Width: variant.Width, Height: variant.Height})
					continue
				}
				variantDestination := MediaVariantKey(destination, variant.Width)
				variantCopied, variantErr := s.copyContent(ctx, variant.Key, variantDestination)
				if variantErr != nil {
					return "", 0, variantErr
				}
				if variantCopied {
					archive.MediaVariants = append(archive.MediaVariants, domain.MediaVariant{Key: variantDestination, Width: variant.Width, Height: variant.Height})
				}
			}
		} else {
			archive.MediaW = 0
			archive.MediaH = 0
		}
	} else {
		archive.MediaW = 0
		archive.MediaH = 0
	}

	encodedArchive, err := attributevalue.MarshalMap(archive)
	if err != nil {
		return "", 0, err
	}
	plan, _ := feedback.Apply(feedback.State{}, feedback.Keep, 0)
	signal := domain.Signal{
		PK: domain.UserPK(userID), SK: domain.SignalSK(item.ItemID), ItemID: item.ItemID, Value: plan.Value,
		Vector: item.Vector, Title: item.Title, FeedID: item.FeedID, CreatedAt: domain.Timestamp(now), Source: plan.Source, ModelVersion: item.ModelVersion,
		ImageVector: item.ImageVector, ImageModelVersion: item.ImageModelVersion,
	}
	heartSignal, err := attributevalue.MarshalMap(signal)
	if err != nil {
		return "", 0, err
	}
	values := map[string]types.AttributeValue{
		":archive": &types.AttributeValueMemberS{Value: archiveSK},
		":one":     &types.AttributeValueMemberN{Value: "1"},
	}
	identity, err := attributevalue.MarshalMap(archiveIdentity(userID, archiveSK, item))
	if err != nil {
		return "", 0, err
	}
	stateWrites := []types.TransactWriteItem{
		{Put: &types.Put{TableName: aws.String(s.table), Item: identity}},
		{Put: &types.Put{TableName: aws.String(s.table), Item: encodedArchive, ConditionExpression: aws.String("attribute_not_exists(SK)")}},
		{Update: &types.Update{
			TableName: aws.String(s.table), Key: key(domain.UserPK(userID), item.SK),
			UpdateExpression:          aws.String("SET archive_sk = :archive REMOVE hearted"),
			ConditionExpression:       aws.String("attribute_exists(PK) AND attribute_not_exists(archive_sk)"),
			ExpressionAttributeValues: map[string]types.AttributeValue{":archive": values[":archive"]},
		}},
	}
	baseWrites := append(append([]types.TransactWriteItem{}, stateWrites...), types.TransactWriteItem{Update: &types.Update{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), "PROFILE"),
		UpdateExpression: aws.String("ADD heart_count :one"), ExpressionAttributeValues: map[string]types.AttributeValue{":one": values[":one"]},
	}})
	withSignal := append(append([]types.TransactWriteItem{}, stateWrites...), types.TransactWriteItem{Update: &types.Update{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), "PROFILE"),
		UpdateExpression: aws.String("ADD heart_count :one, signal_count :one"), ExpressionAttributeValues: map[string]types.AttributeValue{":one": values[":one"]},
	}}, types.TransactWriteItem{Put: &types.Put{
		TableName: aws.String(s.table), Item: heartSignal, ConditionExpression: aws.String("attribute_not_exists(SK)"),
	}})
	err = s.transact(ctx, withSignal)
	signalChanged := err == nil
	var oldSignal *domain.Signal
	for attempt := 0; isTransactionCanceled(err) && attempt < 4; attempt++ {
		// Read the full signal so replacing a bury can undo its model contribution.
		previous, readErr := s.db.GetItem(ctx, &dynamodb.GetItemInput{
			TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.SignalSK(itemID)), ConsistentRead: aws.Bool(true),
		})
		if readErr != nil {
			return "", 0, readErr
		}
		if len(previous.Item) == 0 {
			err = s.transact(ctx, withSignal)
			signalChanged = err == nil
			continue
		}
		var old domain.Signal
		if decodeErr := attributevalue.UnmarshalMap(previous.Item, &old); decodeErr != nil {
			return "", 0, decodeErr
		}
		retry := append([]types.TransactWriteItem{}, baseWrites...)
		plan, _ := feedback.Apply(feedback.State{Value: old.Value, Source: old.Source}, feedback.Keep, 0)
		if !plan.Preserve {
			retry = append(retry, types.TransactWriteItem{Put: &types.Put{
				TableName: aws.String(s.table), Item: heartSignal,
				ConditionExpression:       aws.String("#value <= :zero"),
				ExpressionAttributeNames:  map[string]string{"#value": "value"},
				ExpressionAttributeValues: map[string]types.AttributeValue{":zero": &types.AttributeValueMemberN{Value: "0"}},
			}})
		} else {
			// Preserve boosts only while they still exist; a concurrent bury or
			// removal must retry with the appropriate signal and count update.
			retry = append(retry, types.TransactWriteItem{ConditionCheck: &types.ConditionCheck{
				TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.SignalSK(itemID)),
				ConditionExpression:       aws.String("#value > :zero"),
				ExpressionAttributeNames:  map[string]string{"#value": "value"},
				ExpressionAttributeValues: map[string]types.AttributeValue{":zero": &types.AttributeValueMemberN{Value: "0"}},
			}})
		}
		err = s.transact(ctx, retry)
		if err == nil && !plan.Preserve {
			oldSignal = &old
			signalChanged = true
		}
	}
	if err != nil {
		// A concurrent identical heart may have won between the read and the
		// transaction. Report that durable state as the idempotent result.
		current, currentErr := s.Item(ctx, userID, itemID)
		if currentErr == nil && current.ArchiveSK != "" {
			count, countErr := s.heartCount(ctx, userID)
			return current.ArchiveSK, count, countErr
		}
		return "", 0, err
	}
	if signalChanged {
		if modelErr := s.applyExplicitModelUpdate(ctx, userID, oldSignal, &signal, item.ModelVersion); modelErr != nil {
			slog.ErrorContext(ctx, "increment heart ranking model", "user", userID, "item_id", itemID, "error", modelErr)
		}
	}
	count, err := s.heartCount(ctx, userID)
	return archiveSK, count, err
}

func (s *Store) removeHeart(ctx context.Context, userID, itemID string) (string, int, error) {
	item, itemErr := s.Item(ctx, userID, itemID)
	if itemErr != nil && !errors.Is(itemErr, ErrNotFound) {
		return "", 0, itemErr
	}
	var archive domain.Item
	var err error
	if itemErr == nil && item.ArchiveSK != "" {
		archive, err = s.archiveItemBySK(ctx, userID, item.ArchiveSK)
	} else {
		archive, err = s.ArchiveItem(ctx, userID, itemID)
	}
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			count, countErr := s.heartCount(ctx, userID)
			return "", count, countErr
		}
		return "", 0, err
	}

	signalResult, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.SignalSK(itemID)), ConsistentRead: aws.Bool(true),
	})
	if err != nil {
		return "", 0, err
	}
	var old domain.Signal
	if err := attributevalue.UnmarshalMap(signalResult.Item, &old); err != nil {
		return "", 0, err
	}

	minusOne := &types.AttributeValueMemberN{Value: "-1"}
	baseWrites := []types.TransactWriteItem{
		{Delete: &types.Delete{
			TableName: aws.String(s.table), Key: key(domain.UserPK(userID), archive.SK),
			ConditionExpression: aws.String("attribute_exists(SK)"),
		}},
	}
	if itemErr == nil {
		baseWrites = append(baseWrites, types.TransactWriteItem{Update: &types.Update{
			TableName: aws.String(s.table), Key: key(domain.UserPK(userID), item.SK),
			UpdateExpression:          aws.String("REMOVE archive_sk, hearted"),
			ConditionExpression:       aws.String("archive_sk = :archive"),
			ExpressionAttributeValues: map[string]types.AttributeValue{":archive": &types.AttributeValueMemberS{Value: archive.SK}},
		}})
	}
	identityValues := map[string]types.AttributeValue{":archive": &types.AttributeValueMemberS{Value: archive.SK}}
	identityCondition := "attribute_not_exists(SK) OR item_sk = :archive"
	if itemErr == nil {
		identityValues[":live"] = &types.AttributeValueMemberS{Value: item.SK}
		identityCondition += " OR item_sk = :live"
		identity, marshalErr := attributevalue.MarshalMap(domain.ItemIdentity{
			PK: domain.UserPK(userID), SK: domain.ItemIdentitySK(itemID), ItemSK: item.SK, TTL: item.TTL,
		})
		if marshalErr != nil {
			return "", 0, marshalErr
		}
		baseWrites = append(baseWrites, types.TransactWriteItem{Put: &types.Put{
			TableName: aws.String(s.table), Item: identity, ConditionExpression: aws.String(identityCondition), ExpressionAttributeValues: identityValues,
		}})
	} else {
		baseWrites = append(baseWrites, types.TransactWriteItem{Delete: &types.Delete{
			TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.ItemIdentitySK(itemID)),
			ConditionExpression: aws.String(identityCondition + " OR #ttl <= :now"), ExpressionAttributeNames: map[string]string{"#ttl": "ttl"},
			ExpressionAttributeValues: map[string]types.AttributeValue{":archive": identityValues[":archive"], ":now": &types.AttributeValueMemberN{Value: strconv.FormatInt(time.Now().Unix(), 10)}},
		}}, types.TransactWriteItem{Put: &types.Put{
			// The identity goes, so a Kept Item from before ADR 0008 must not
			// leave without a known marker.
			TableName: aws.String(s.table), Item: knownMarker(domain.UserPK(userID), itemID),
		}})
	}
	stateWrites := append(append([]types.TransactWriteItem{}, baseWrites...), types.TransactWriteItem{Update: &types.Update{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), "PROFILE"),
		UpdateExpression:          aws.String("ADD heart_count :minus_one"),
		ExpressionAttributeValues: map[string]types.AttributeValue{":minus_one": minusOne},
	}})

	stateWrites = append(stateWrites, types.TransactWriteItem{ConditionCheck: &types.ConditionCheck{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.SignalSK(itemID)),
		ConditionExpression: aws.String("attribute_not_exists(SK)"),
	}})
	// Unkeep always clears feedback, including an explicit Boost made before Keep.
	signalDeleted := len(signalResult.Item) > 0
	if signalDeleted {
		values := map[string]types.AttributeValue{}
		names := map[string]string{}
		conditions := []string{"attribute_exists(SK)"}
		// Match the snapshot used for the model update; concurrent feedback must retry.
		for _, field := range []string{"created_at", "value", "source", "vector", "model_version", "image_vector", "image_model_version"} {
			names["#"+field] = field
			if value, ok := signalResult.Item[field]; ok {
				values[":"+field] = value
				conditions = append(conditions, "#"+field+" = :"+field)
			} else {
				conditions = append(conditions, "attribute_not_exists(#"+field+")")
			}
		}
		writes := append(append([]types.TransactWriteItem{}, baseWrites...), types.TransactWriteItem{Update: &types.Update{
			TableName: aws.String(s.table), Key: key(domain.UserPK(userID), "PROFILE"),
			UpdateExpression:          aws.String("ADD heart_count :minus_one, signal_count :minus_one"),
			ExpressionAttributeValues: map[string]types.AttributeValue{":minus_one": minusOne},
		}}, types.TransactWriteItem{Delete: &types.Delete{
			TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.SignalSK(itemID)),
			ConditionExpression:      aws.String(strings.Join(conditions, " AND ")),
			ExpressionAttributeNames: names, ExpressionAttributeValues: values,
		}})
		err = s.transact(ctx, writes)
		if isTransactionCanceled(err) {
			// Only finish without a decrement if the signal was concurrently removed.
			err = s.transact(ctx, stateWrites)
			signalDeleted = false
		}
	} else {
		err = s.transact(ctx, stateWrites)
	}

	if err != nil {
		if _, currentErr := s.ArchiveItem(ctx, userID, itemID); errors.Is(currentErr, ErrNotFound) {
			count, countErr := s.heartCount(ctx, userID)
			return "", count, countErr
		}
		return "", 0, err
	}
	if signalDeleted {
		if modelErr := s.applyExplicitModelUpdate(ctx, userID, &old, nil, old.ModelVersion); modelErr != nil {
			slog.ErrorContext(ctx, "decrement heart ranking model", "user", userID, "item_id", itemID, "error", modelErr)
		}
	}
	s.deleteArchiveContent(ctx, userID, itemID, archive.MediaVariants)
	count, err := s.heartCount(ctx, userID)
	return "", count, err
}

func (s *Store) transact(ctx context.Context, writes []types.TransactWriteItem) error {
	_, err := s.db.TransactWriteItems(ctx, &dynamodb.TransactWriteItemsInput{TransactItems: writes})
	return err
}

func isTransactionCanceled(err error) bool {
	var canceled *types.TransactionCanceledException
	return errors.As(err, &canceled)
}

func transactionConditionFailed(err error) bool {
	var canceled *types.TransactionCanceledException
	if !errors.As(err, &canceled) {
		return false
	}
	for index, reason := range canceled.CancellationReasons {
		// In PutItem the counter slot drops items whose feed was deleted during
		// ingestion, and the known and link slots drop an Item Sema already knows (ADR 0008).
		if index < putItemSlots && aws.ToString(reason.Code) == "ConditionalCheckFailed" {
			return true
		}
	}
	return false
}

func transactionConflicted(err error) bool {
	var canceled *types.TransactionCanceledException
	if !errors.As(err, &canceled) {
		return false
	}
	for _, reason := range canceled.CancellationReasons {
		if aws.ToString(reason.Code) == "TransactionConflict" {
			return true
		}
	}
	return false
}

func (s *Store) heartCount(ctx context.Context, userID string) (int, error) {
	user, err := s.User(ctx, userID)
	if err != nil {
		return 0, err
	}
	return user.HeartCount, nil
}

func (s *Store) copyContent(ctx context.Context, source, destination string) (bool, error) {
	if s.s3 == nil || s.bucket == "" {
		return false, fmt.Errorf("content storage is not configured")
	}
	_, err := s.s3.CopyObject(ctx, &s3.CopyObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(destination),
		CopySource: aws.String(url.PathEscape(s.bucket + "/" + strings.TrimLeft(source, "/"))),
	})
	if err == nil {
		return true, nil
	}
	var apiErr smithy.APIError
	if errors.As(err, &apiErr) && (apiErr.ErrorCode() == "NoSuchKey" || apiErr.ErrorCode() == "NotFound" || apiErr.ErrorCode() == "404") {
		return false, nil
	}
	return false, err
}

func (s *Store) deleteArchiveContent(ctx context.Context, userID, itemID string, variants []domain.MediaVariant) {
	if s.s3 == nil || s.bucket == "" {
		return
	}
	keys := []string{ArchiveBodyKey(userID, itemID), ArchiveMediaKey(userID, itemID)}
	if body, _, err := s.Content(ctx, ArchiveBodyKey(userID, itemID)); err == nil {
		prefix := "archive/" + userID + "/" + itemID + "/"
		pattern := archiveAssetPattern(s.ContentURL(prefix))
		seen := map[string]bool{}
		for _, asset := range pattern.FindAllString(string(body), -1) {
			objectKey := prefix + strings.TrimPrefix(asset, s.ContentURL(prefix))
			if !seen[objectKey] {
				keys = append(keys, objectKey)
				seen[objectKey] = true
			}
		}
	} else {
		var apiErr smithy.APIError
		missing := errors.As(err, &apiErr) && (apiErr.ErrorCode() == "NoSuchKey" || apiErr.ErrorCode() == "NotFound" || apiErr.ErrorCode() == "404")
		if !missing {
			// Keep the HTML manifest so cleanup can still discover inline assets
			// after a transient storage or permission failure is repaired.
			slog.ErrorContext(ctx, "read archived content for cleanup", "user", userID, "item_id", itemID, "error", err)
			return
		}
	}
	for _, variant := range variants {
		if variant.Key != "" && variant.Key != ArchiveMediaKey(userID, itemID) {
			keys = append(keys, variant.Key)
		}
	}
	for _, objectKey := range keys {
		if _, err := s.s3.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(objectKey)}); err != nil {
			slog.ErrorContext(ctx, "delete archived content", "key", objectKey, "error", err)
		}
	}
}

func (s *Store) Signals(ctx context.Context, userID string) ([]domain.Signal, error) {
	result := []domain.Signal{}
	var start map[string]types.AttributeValue
	for {
		response, err := s.db.Query(ctx, &dynamodb.QueryInput{
			TableName: aws.String(s.table), KeyConditionExpression: aws.String("PK = :pk AND begins_with(SK, :prefix)"),
			ExpressionAttributeValues: map[string]types.AttributeValue{
				":pk": &types.AttributeValueMemberS{Value: domain.UserPK(userID)}, ":prefix": &types.AttributeValueMemberS{Value: "S#"},
			}, ExclusiveStartKey: start, ConsistentRead: aws.Bool(true),
		})
		if err != nil {
			return nil, err
		}
		var page []domain.Signal
		if err := attributevalue.UnmarshalListOfMaps(response.Items, &page); err != nil {
			return nil, err
		}
		result = append(result, page...)
		start = response.LastEvaluatedKey
		if len(start) == 0 {
			return result, nil
		}
	}
}

func (s *Store) Behaviours(ctx context.Context, userID string) ([]domain.Behaviour, error) {
	result := []domain.Behaviour{}
	var start map[string]types.AttributeValue
	for {
		response, err := s.db.Query(ctx, &dynamodb.QueryInput{
			TableName: aws.String(s.table), KeyConditionExpression: aws.String("PK = :pk AND begins_with(SK, :prefix)"),
			ExpressionAttributeValues: map[string]types.AttributeValue{
				":pk": &types.AttributeValueMemberS{Value: domain.UserPK(userID)}, ":prefix": &types.AttributeValueMemberS{Value: "B#"},
			}, ExclusiveStartKey: start, ConsistentRead: aws.Bool(true),
		})
		if err != nil {
			return nil, err
		}
		var page []domain.Behaviour
		if err := attributevalue.UnmarshalListOfMaps(response.Items, &page); err != nil {
			return nil, err
		}
		result = append(result, page...)
		start = response.LastEvaluatedKey
		if len(start) == 0 {
			return result, nil
		}
	}
}

func (s *Store) Behaviour(ctx context.Context, userID, itemID string) (domain.Behaviour, error) {
	response, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.BehaviourSK(itemID)), ConsistentRead: aws.Bool(true),
	})
	if err != nil {
		return domain.Behaviour{}, err
	}
	if len(response.Item) == 0 {
		return domain.Behaviour{}, ErrNotFound
	}
	var row domain.Behaviour
	return row, attributevalue.UnmarshalMap(response.Item, &row)
}

type BehaviourEvent struct {
	Opened         bool
	DwellMS        *int64
	ClickedThrough bool
	Shared         bool
}

// RecordBehaviour uses independent monotonic updates: flags only ever become
// true, and the dwell update is conditional on increasing the stored maximum.
func (s *Store) RecordBehaviour(ctx context.Context, userID string, item domain.Item, event BehaviourEvent) error {
	now := time.Now().UTC()
	names := map[string]string{
		"#vector": "vector",
		"#ttl":    "ttl",
	}
	values := map[string]types.AttributeValue{
		":opened": &types.AttributeValueMemberS{Value: domain.Timestamp(now)},
		":item":   &types.AttributeValueMemberS{Value: item.ItemID},
		":feed":   &types.AttributeValueMemberS{Value: item.FeedID},
		":title":  &types.AttributeValueMemberS{Value: item.Title},
		":vector": &types.AttributeValueMemberB{Value: item.Vector},
		":ttl":    &types.AttributeValueMemberN{Value: strconv.FormatInt(now.Add(90*24*time.Hour).Unix(), 10)},
	}
	sets := []string{
		"opened_at = if_not_exists(opened_at, :opened)",
		"item_id = if_not_exists(item_id, :item)",
		"feed_id = if_not_exists(feed_id, :feed)",
		"title = if_not_exists(title, :title)",
		"#vector = if_not_exists(#vector, :vector)",
		"#ttl = if_not_exists(#ttl, :ttl)",
	}
	if item.ModelVersion != "" {
		values[":version"] = &types.AttributeValueMemberS{Value: item.ModelVersion}
		sets = append(sets, "model_version = if_not_exists(model_version, :version)")
	}
	if len(item.ImageVector) > 0 {
		values[":image_vector"] = &types.AttributeValueMemberB{Value: item.ImageVector}
		sets = append(sets, "image_vector = if_not_exists(image_vector, :image_vector)")
		if item.ImageModelVersion != "" {
			values[":image_version"] = &types.AttributeValueMemberS{Value: item.ImageModelVersion}
			sets = append(sets, "image_model_version = if_not_exists(image_model_version, :image_version)")
		}
	}
	if event.Opened {
		values[":open"] = &types.AttributeValueMemberBOOL{Value: true}
		sets = append(sets, "opened = :open")
	}
	if event.ClickedThrough {
		values[":clicked"] = &types.AttributeValueMemberBOOL{Value: true}
		sets = append(sets, "clicked_through = :clicked")
	}
	if event.Shared {
		names["#shared"] = "shared"
		values[":shared"] = &types.AttributeValueMemberBOOL{Value: true}
		sets = append(sets, "#shared = :shared")
	}
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.BehaviourSK(item.ItemID)),
		UpdateExpression: aws.String("SET " + strings.Join(sets, ", ")), ExpressionAttributeNames: names, ExpressionAttributeValues: values,
	})
	if err != nil {
		return err
	}
	if event.DwellMS == nil {
		return nil
	}
	_, err = s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.BehaviourSK(item.ItemID)),
		UpdateExpression:          aws.String("SET dwell_ms = :dwell"),
		ConditionExpression:       aws.String("attribute_not_exists(dwell_ms) OR dwell_ms < :dwell"),
		ExpressionAttributeValues: map[string]types.AttributeValue{":dwell": &types.AttributeValueMemberN{Value: strconv.FormatInt(*event.DwellMS, 10)}},
	})
	var conditional *types.ConditionalCheckFailedException
	if errors.As(err, &conditional) {
		return nil
	}
	return err
}

func (s *Store) Model(ctx context.Context, userID string) (domain.Model, error) {
	response, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), "MODEL"), ConsistentRead: aws.Bool(true),
	})
	if err != nil {
		return domain.Model{}, err
	}
	if len(response.Item) == 0 {
		return domain.Model{}, score.ErrModelNotFound
	}
	var model domain.Model
	return model, attributevalue.UnmarshalMap(response.Item, &model)
}

func (s *Store) PutModel(ctx context.Context, model domain.Model) error {
	encoded, err := attributevalue.MarshalMap(model)
	if err != nil {
		return err
	}
	_, err = s.db.PutItem(ctx, &dynamodb.PutItemInput{TableName: aws.String(s.table), Item: encoded})
	return err
}

func (s *Store) RecomputeModel(ctx context.Context, userID, version, imageVersion string) (domain.Model, error) {
	for attempt := 0; attempt < 4; attempt++ {
		previous, getErr := s.Model(ctx, userID)
		if getErr != nil && !errors.Is(getErr, score.ErrModelNotFound) {
			return domain.Model{}, getErr
		}
		signals, err := s.Signals(ctx, userID)
		if err != nil {
			return domain.Model{}, err
		}
		behaviours, err := s.Behaviours(ctx, userID)
		if err != nil {
			return domain.Model{}, err
		}
		model := score.BuildModel(userID, signals, behaviours, time.Now().UTC(), version, imageVersion)
		if getErr == nil {
			model.ReplayTS, model.ReplayVersion = previous.ReplayTS, previous.ReplayVersion
			model.SizeCutoffs, model.TagSizeCutoffs = previous.SizeCutoffs, previous.TagSizeCutoffs
		}
		err = s.putModelIfUnchanged(ctx, model, previous.ComputedAt)
		var conditional *types.ConditionalCheckFailedException
		if errors.As(err, &conditional) {
			continue
		}
		return model, err
	}
	return domain.Model{}, errors.New("ranking model changed too frequently")
}

// SignalValues returns the user's Boost (1) and Bury (-1) values for itemIDs,
// leaving out neutral Items.
func (s *Store) SignalValues(ctx context.Context, userID string, itemIDs []string) (map[string]int, error) {
	return s.signalValues(ctx, userID, itemIDs, false)
}

// SignalValuesConsistent is SignalValues read strongly consistent, for
// renders cached under a FEEDBACK_VERSION read before them (ADR 0007).
func (s *Store) SignalValuesConsistent(ctx context.Context, userID string, itemIDs []string) (map[string]int, error) {
	return s.signalValues(ctx, userID, itemIDs, true)
}

func (s *Store) signalValues(ctx context.Context, userID string, itemIDs []string, consistent bool) (map[string]int, error) {
	result := make(map[string]int, len(itemIDs))
	if len(itemIDs) == 0 {
		return result, nil
	}
	keys := make([]map[string]types.AttributeValue, 0, len(itemIDs))
	seen := make(map[string]bool, len(itemIDs))
	for _, itemID := range itemIDs {
		if seen[itemID] {
			continue
		}
		seen[itemID] = true
		keys = append(keys, key(domain.UserPK(userID), domain.SignalSK(itemID)))
	}
	err := s.batchGet(ctx, keys, types.KeysAndAttributes{
		ProjectionExpression: aws.String("SK, #value"), ExpressionAttributeNames: map[string]string{"#value": "value"},
		ConsistentRead: aws.Bool(consistent),
	}, "signal", func(row map[string]types.AttributeValue) error {
		var signal struct {
			SK    string `dynamodbav:"SK"`
			Value int    `dynamodbav:"value"`
		}
		if err := attributevalue.UnmarshalMap(row, &signal); err != nil {
			return err
		}
		result[strings.TrimPrefix(signal.SK, "S#")] = signal.Value
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

// SetSignal Boosts, Buries or clears the user's Signal on item, then moves
// their FeedbackVersion once, as change describes.
func (s *Store) SetSignal(ctx context.Context, userID string, item domain.Item, value int) error {
	plan, err := feedback.Apply(feedback.State{Kept: feedback.Kept(item)}, feedback.Signal, value)
	if err != nil {
		// Rejected before writing, so other instances have nothing to drop.
		return err
	}
	_, err = s.change(ctx, userID, domain.FeedbackVersionSK, func(s *Store) error {
		return s.setSignal(ctx, userID, item, plan)
	})
	return err
}

func (s *Store) setSignal(ctx context.Context, userID string, item domain.Item, plan feedback.Plan) error {
	value := plan.Value
	if plan.DeletesSignal() {
		response, err := s.db.DeleteItem(ctx, &dynamodb.DeleteItemInput{
			TableName: aws.String(s.table), Key: key(domain.UserPK(userID), domain.SignalSK(item.ItemID)), ReturnValues: types.ReturnValueAllOld,
		})
		if err != nil || len(response.Attributes) == 0 {
			return err
		}
		var old domain.Signal
		if err := attributevalue.UnmarshalMap(response.Attributes, &old); err != nil {
			return err
		}
		if err := s.addSignalCount(ctx, userID, -1); err != nil {
			return err
		}
		return s.applyExplicitModelUpdate(ctx, userID, &old, nil, item.ModelVersion)
	}
	signal := domain.Signal{
		PK: domain.UserPK(userID), SK: domain.SignalSK(item.ItemID), ItemID: item.ItemID, Value: value,
		Vector: item.Vector, Title: item.Title, FeedID: item.FeedID, CreatedAt: domain.Timestamp(time.Now()), ModelVersion: item.ModelVersion,
		ImageVector: item.ImageVector, ImageModelVersion: item.ImageModelVersion,
	}
	signal.Source = plan.Source
	encoded, err := attributevalue.MarshalMap(signal)
	if err != nil {
		return err
	}
	response, err := s.db.PutItem(ctx, &dynamodb.PutItemInput{TableName: aws.String(s.table), Item: encoded, ReturnValues: types.ReturnValueAllOld})
	if err != nil {
		return err
	}
	var old *domain.Signal
	if len(response.Attributes) > 0 {
		old = &domain.Signal{}
		if err := attributevalue.UnmarshalMap(response.Attributes, old); err != nil {
			return err
		}
	} else if err := s.addSignalCount(ctx, userID, 1); err != nil {
		return err
	}
	return s.applyExplicitModelUpdate(ctx, userID, old, &signal, item.ModelVersion)
}

func (s *Store) applyExplicitModelUpdate(ctx context.Context, userID string, oldSignal, newSignal *domain.Signal, version string) error {
	var behaviour *domain.Behaviour
	if row, getErr := s.Behaviour(ctx, userID, firstSignalItemID(oldSignal, newSignal)); getErr == nil {
		behaviour = &row
	} else if !errors.Is(getErr, ErrNotFound) {
		return getErr
	}
	for attempt := 0; attempt < 4; attempt++ {
		imageVersion := signalImageVersion(oldSignal, newSignal)
		model, err := s.Model(ctx, userID)
		if err != nil {
			if !errors.Is(err, score.ErrModelNotFound) {
				return err
			}
			if version == "" {
				version = score.LegacyEmbeddingVersion
			}
			_, err = s.RecomputeModel(ctx, userID, version, imageVersion)
			return err
		}
		if version == "" {
			version = model.Version
		}
		if model.Version != version && version != "" {
			_, err = s.RecomputeModel(ctx, userID, version, chooseVersion(imageVersion, model.ImageVersion))
			return err
		}
		if imageVersion != "" && model.ImageVersion != imageVersion {
			_, err = s.RecomputeModel(ctx, userID, version, imageVersion)
			return err
		}
		previousComputedAt := model.ComputedAt
		if !score.ApplyExplicit(&model, oldSignal, newSignal, behaviour, time.Now().UTC()) {
			_, err = s.RecomputeModel(ctx, userID, version, chooseVersion(imageVersion, model.ImageVersion))
			return err
		}
		err = s.putModelIfUnchanged(ctx, model, previousComputedAt)
		var conditional *types.ConditionalCheckFailedException
		if errors.As(err, &conditional) {
			continue
		}
		return err
	}
	return errors.New("ranking model changed too frequently")
}

func signalImageVersion(signals ...*domain.Signal) string {
	for _, signal := range signals {
		if signal != nil && len(signal.ImageVector) > 0 && signal.ImageModelVersion != "" {
			return signal.ImageModelVersion
		}
	}
	return ""
}

func chooseVersion(preferred, fallback string) string {
	if preferred != "" {
		return preferred
	}
	return fallback
}

// PutModelIfUnchanged writes a model only if its computation timestamp still matches.
func (s *Store) PutModelIfUnchanged(ctx context.Context, model domain.Model, previousComputedAt string) error {
	return s.putModelIfUnchanged(ctx, model, previousComputedAt)
}

func (s *Store) putModelIfUnchanged(ctx context.Context, model domain.Model, previousComputedAt string) error {
	encoded, err := attributevalue.MarshalMap(model)
	if err != nil {
		return err
	}
	input := &dynamodb.PutItemInput{
		TableName: aws.String(s.table), Item: encoded,
		ExpressionAttributeNames: map[string]string{"#computed": "computed_at"},
	}
	if previousComputedAt == "" {
		input.ConditionExpression = aws.String("attribute_not_exists(#computed)")
	} else {
		input.ConditionExpression = aws.String("#computed = :previous")
		input.ExpressionAttributeValues = map[string]types.AttributeValue{
			":previous": &types.AttributeValueMemberS{Value: previousComputedAt},
		}
	}
	_, err = s.db.PutItem(ctx, input)
	return err
}

func firstSignalItemID(oldSignal, newSignal *domain.Signal) string {
	if newSignal != nil {
		return newSignal.ItemID
	}
	if oldSignal != nil {
		return oldSignal.ItemID
	}
	return ""
}

func (s *Store) addSignalCount(ctx context.Context, userID string, delta int) error {
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(s.table), Key: key(domain.UserPK(userID), "PROFILE"),
		UpdateExpression:          aws.String("ADD signal_count :delta"),
		ExpressionAttributeValues: map[string]types.AttributeValue{":delta": &types.AttributeValueMemberN{Value: strconv.Itoa(delta)}},
	})
	return err
}

func (s *Store) ResolveRead(ctx context.Context, userID string, items []domain.Item, snapshot map[string]bool) error {
	if len(items) == 0 {
		return nil
	}
	if snapshot != nil {
		read, err := s.readSnapshot(ctx, userID, snapshot)
		if err != nil {
			return err
		}
		for i := range items {
			items[i].Read = read[items[i].ItemID]
		}
		return nil
	}

	keys := make([]map[string]types.AttributeValue, 0, len(items))
	seen := make(map[string]bool, len(items))
	for _, item := range items {
		if seen[item.ItemID] {
			continue
		}
		seen[item.ItemID] = true
		keys = append(keys, key(domain.UserPK(userID), domain.ReadSK(item.ItemID)))
	}
	read := make(map[string]bool)
	err := s.batchGet(ctx, keys, types.KeysAndAttributes{ProjectionExpression: aws.String("SK")}, "read-state", func(row map[string]types.AttributeValue) error {
		if value, ok := row["SK"].(*types.AttributeValueMemberS); ok {
			read[strings.TrimPrefix(value.Value, "R#")] = true
		}
		return nil
	})
	if err != nil {
		return err
	}
	for i := range items {
		items[i].Read = read[items[i].ItemID]
	}
	return nil
}

// SetRead marks ids read or unread and returns the user's new ReadVersion,
// or 0 when nothing was written. The version moves once, after the marker
// writes, so a reader that sees it also sees them; a failed chunk moves it
// too, as change describes.
func (s *Store) SetRead(ctx context.Context, userID string, ids []string, read bool) (int64, error) {
	if len(ids) == 0 {
		return 0, nil
	}
	unique := make([]string, 0, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			unique = append(unique, id)
		}
	}
	return s.change(ctx, userID, domain.ReadVersionSK, func(s *Store) error {
		// Resolve only live rows: Read lapses with the Item, including when
		// kept, and the unread flag lives on the live row.
		live, _, err := s.resolveLiveItemIDs(ctx, userID, unique, true, s.legacyReadFallback)
		if err != nil {
			return err
		}
		pending := make([]string, 0, len(unique))
		for _, id := range unique {
			if _, ok := live[id]; ok || !read {
				pending = append(pending, id)
			}
		}
		for len(pending) > 0 {
			count := min(setReadTransactionItems, len(pending))
			if err := s.setReadChunk(ctx, userID, pending[:count], live, read, time.Now().UTC()); err != nil {
				return err
			}
			pending = pending[count:]
		}
		return nil
	})
}

// setReadTransactionItems keeps each chunk's marker and live-row actions within
// DynamoDB's 100-action transaction limit.
const setReadTransactionItems = 50

// setReadChunk changes the R# marker and the live row's unread_pk in one
// transaction, so concurrent read and unread requests cannot leave an unread
// Item outside the unread index. Items whose live row disappears are dropped
// from the live-row update and the chunk is retried; conflicts back off.
func (s *Store) setReadChunk(ctx context.Context, userID string, ids []string, live map[string]domain.Item, read bool, now time.Time) error {
	pk := domain.UserPK(userID)
	live = maps.Clone(live)
	const maxConflicts = 5
	for conflicts := 0; ; {
		writes := make([]types.TransactWriteItem, 0, 2*len(ids))
		actionIDs := make([]string, 0, 2*len(ids))
		for _, id := range ids {
			item, isLive := live[id]
			if read {
				if !isLive {
					continue
				}
				row, err := attributevalue.MarshalMap(domain.Read{PK: pk, SK: domain.ReadSK(id), ReadAt: domain.Timestamp(now), TTL: item.TTL})
				if err != nil {
					return err
				}
				writes = append(writes,
					types.TransactWriteItem{Put: &types.Put{TableName: aws.String(s.table), Item: row}},
					types.TransactWriteItem{Update: s.unreadPKUpdate(pk, item.SK, false)})
				actionIDs = append(actionIDs, id, id)
				continue
			}
			writes = append(writes, types.TransactWriteItem{Delete: &types.Delete{TableName: aws.String(s.table), Key: key(pk, domain.ReadSK(id))}})
			actionIDs = append(actionIDs, id)
			if isLive {
				writes = append(writes, types.TransactWriteItem{Update: s.unreadPKUpdate(pk, item.SK, true)})
				actionIDs = append(actionIDs, id)
			}
		}
		if len(writes) == 0 {
			return nil
		}
		err := s.transact(ctx, writes)
		var canceled *types.TransactionCanceledException
		errors.As(err, &canceled)
		switch {
		case err == nil:
			return nil
		case canceledBecause(err, "ConditionalCheckFailed"):
			for index, reason := range canceled.CancellationReasons {
				if index < len(actionIDs) && aws.ToString(reason.Code) == "ConditionalCheckFailed" {
					delete(live, actionIDs[index])
				}
			}
		case canceledBecause(err, "TransactionConflict") && conflicts < maxConflicts-1:
			if sleepErr := s.conflictBackoff(ctx, conflicts); sleepErr != nil {
				return sleepErr
			}
			conflicts++
		default:
			return err
		}
	}
}

func (s *Store) PutContent(ctx context.Context, objectKey, contentType string, body []byte) error {
	if s.s3 == nil || s.bucket == "" {
		return fmt.Errorf("content storage is not configured")
	}
	_, err := s.s3.PutObject(ctx, &s3.PutObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(objectKey), Body: bytes.NewReader(body), ContentType: aws.String(contentType),
		CacheControl: aws.String("public,max-age=604800,immutable"),
	})
	return err
}

func (s *Store) Content(ctx context.Context, objectKey string) ([]byte, string, error) {
	response, err := s.s3.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(objectKey)})
	if err != nil {
		return nil, "", err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	return body, aws.ToString(response.ContentType), err
}

func (s *Store) ContentExists(ctx context.Context, objectKey string) (bool, error) {
	if objectKey == "" {
		return false, nil
	}
	_, err := s.s3.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(objectKey)})
	if err == nil {
		return true, nil
	}
	var apiErr smithy.APIError
	if errors.As(err, &apiErr) && (apiErr.ErrorCode() == "NoSuchKey" || apiErr.ErrorCode() == "NotFound" || apiErr.ErrorCode() == "404") {
		return false, nil
	}
	return false, err
}

func (s *Store) ContentURL(objectKey string) string {
	if objectKey == "" {
		return ""
	}
	return s.contentURL + "/" + strings.TrimLeft(objectKey, "/")
}

func (s *Store) PublicItem(item domain.Item) domain.Item {
	item.Hearted = item.ArchiveSK != "" || item.HeartedTS != ""
	item.MediaKey = s.ContentURL(item.MediaKey)
	item.MediaVariants = append([]domain.MediaVariant(nil), item.MediaVariants...)
	for index := range item.MediaVariants {
		item.MediaVariants[index].Key = s.ContentURL(item.MediaVariants[index].Key)
	}
	item.BodyKey = s.ContentURL(item.BodyKey)
	item.FaviconKey = s.ContentURL(item.FaviconKey)
	item.Vector = nil
	item.ImageVector = nil
	item.ImageModelVersion = ""
	return item
}

func key(pk, sk string) map[string]types.AttributeValue {
	return map[string]types.AttributeValue{"PK": &types.AttributeValueMemberS{Value: pk}, "SK": &types.AttributeValueMemberS{Value: sk}}
}

func encodeCursor(last map[string]types.AttributeValue) (string, error) {
	if len(last) == 0 {
		return "", nil
	}
	value := cursor{}
	if pk, ok := last["PK"].(*types.AttributeValueMemberS); ok {
		value.PK = pk.Value
	}
	if sk, ok := last["SK"].(*types.AttributeValueMemberS); ok {
		value.SK = sk.Value
	}
	if score, ok := last["score"].(*types.AttributeValueMemberN); ok {
		parsed, err := strconv.ParseFloat(score.Value, 64)
		if err != nil {
			return "", err
		}
		value.Score = &parsed
	}
	raw, err := json.Marshal(value)
	return base64.RawURLEncoding.EncodeToString(raw), err
}

func decodeCursor(encoded string) (map[string]types.AttributeValue, error) {
	if encoded == "" {
		return nil, nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return nil, ErrInvalidCursor
	}
	var value cursor
	if err := json.Unmarshal(raw, &value); err != nil || value.PK == "" || value.SK == "" {
		return nil, ErrInvalidCursor
	}
	result := key(value.PK, value.SK)
	if value.Score != nil {
		result["score"] = &types.AttributeValueMemberN{Value: strconv.FormatFloat(*value.Score, 'g', -1, 64)}
	}
	return result, nil
}

var (
	ErrNotFound      = errors.New("not found")
	ErrInvalidCursor = errors.New("invalid cursor")
)

// A nil snapshot means load from storage; an empty non-nil map is authoritative.
func (s *Store) readSnapshot(ctx context.Context, userID string, snapshot map[string]bool) (map[string]bool, error) {
	if snapshot != nil {
		return snapshot, nil
	}
	return s.LoadReadMarkers(ctx, userID)
}
