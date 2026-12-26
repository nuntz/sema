package store

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"
	"github.com/nuntz/sema/internal/domain"
)

func linkedItem(itemID, feedID, link string, published time.Time) domain.Item {
	return domain.Item{
		PK: domain.UserPK("user"), SK: domain.ItemSK(published, itemID), FeedPK: domain.FeedSK(feedID),
		ItemID: itemID, FeedID: feedID, URL: link, Title: "Title of " + itemID, Vector: []byte{1, 2},
		PublishedTS: domain.Timestamp(published), FetchedTS: domain.Timestamp(published), TTL: domain.LiveWindowTTL(published),
	}
}

// userRows returns every row the user has, by sort key.
func userRows(t *testing.T, ctx context.Context, repository *Store, userID string) map[string]map[string]types.AttributeValue {
	t.Helper()
	rows := map[string]map[string]types.AttributeValue{}
	pages := dynamodb.NewQueryPaginator(repository.db, &dynamodb.QueryInput{
		TableName: aws.String(repository.table), KeyConditionExpression: aws.String("PK = :pk"), ConsistentRead: aws.Bool(true),
		ExpressionAttributeValues: map[string]types.AttributeValue{":pk": &types.AttributeValueMemberS{Value: domain.UserPK(userID)}},
	})
	for pages.HasMorePages() {
		page, err := pages.NextPage(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range page.Items {
			rows[row["SK"].(*types.AttributeValueMemberS).Value] = row
		}
	}
	return rows
}

func TestPutItemWithAKnownLinkWritesNothing(t *testing.T) {
	ctx, repository := newIntegrationStore(t)
	putIntegrationFeed(t, ctx, repository, "user", "feed")
	const link = "https://example.com/article"
	now := time.Now()
	if written, err := repository.PutItem(ctx, linkedItem("first", "feed", link, now)); err != nil || !written {
		t.Fatalf("first put = %v, %v", written, err)
	}
	before := userRows(t, ctx, repository, "user")
	marker, ok := before[domain.ItemLinkKnownSK("feed", link)]
	if !ok || marker["ttl"] != nil {
		t.Fatalf("link marker = %v, %v; want one that never expires", marker, ok)
	}

	if written, err := repository.PutItem(ctx, linkedItem("second", "feed", link, now.Add(time.Minute))); err != nil || written {
		t.Fatalf("same link under a new Item ID = %v, %v; want not written", written, err)
	}
	if after := userRows(t, ctx, repository, "user"); !reflect.DeepEqual(after, before) {
		t.Fatalf("a refused Item changed the table:\nbefore %v\nafter  %v", before, after)
	}
}

func TestPutItemWithoutALinkWritesNoLinkMarker(t *testing.T) {
	ctx, repository := newIntegrationStore(t)
	putIntegrationFeed(t, ctx, repository, "user", "feed")
	for _, itemID := range []string{"one", "two"} {
		if written, err := repository.PutItem(ctx, linkedItem(itemID, "feed", "", time.Now())); err != nil || !written {
			t.Fatalf("put %s without a link = %v, %v", itemID, written, err)
		}
	}
	for sk := range userRows(t, ctx, repository, "user") {
		if strings.HasPrefix(sk, "KNOWNLINK#") {
			t.Fatalf("an Item without a link wrote %s", sk)
		}
	}
}

// wantLinkStaysKnown checks that link is ignored under an entry ID Sema has
// not seen, by the feed worker's check and by the backstop in PutItem.
func wantLinkStaysKnown(t *testing.T, ctx context.Context, repository *Store, link string, now time.Time) {
	t.Helper()
	if known, err := repository.ItemKnown(ctx, "user", "feed", "renamed", link); err != nil || known != KnownByLink {
		t.Fatalf("ItemKnown under a new Item ID = %v, %v; want KnownByLink", known, err)
	}
	if written, err := repository.PutItem(ctx, linkedItem("renamed", "feed", link, now)); err != nil || written {
		t.Fatalf("put under a new Item ID = %v, %v; want ignored", written, err)
	}
}

func TestKnownLinkOutlivesTheLiveWindow(t *testing.T) {
	ctx, repository := newIntegrationStore(t)
	putIntegrationFeed(t, ctx, repository, "user", "feed")
	const link = "https://example.com/article"
	now := time.Now()
	repository.now = func() time.Time { return now }
	if written, err := repository.PutItem(ctx, linkedItem("first", "feed", link, now)); err != nil || !written {
		t.Fatalf("first put = %v, %v", written, err)
	}
	wantLinkStaysKnown(t, ctx, repository, link, now)

	now = now.Add(domain.Retention + time.Hour)
	wantLinkStaysKnown(t, ctx, repository, link, now)
}

func TestKnownLinkOutlivesKeepAndUnkeep(t *testing.T) {
	ctx, repository := newIntegrationStore(t)
	if err := repository.EnsureUser(ctx, "user", "reader@example.com"); err != nil {
		t.Fatal(err)
	}
	putIntegrationFeed(t, ctx, repository, "user", "feed")
	repository.s3 = &archiveObjectStore{objects: map[string]bool{}}
	repository.bucket = "content"
	const link = "https://example.com/article"
	now := time.Now()
	item := linkedItem("kept", "feed", link, now)
	if written, err := repository.PutItem(ctx, item); err != nil || !written {
		t.Fatalf("put = %v, %v", written, err)
	}
	if _, _, err := repository.SetHeart(ctx, "user", item.ItemID, true); err != nil {
		t.Fatal(err)
	}
	wantLinkStaysKnown(t, ctx, repository, link, now)
	// The Live Window ends while the Item is Kept.
	if _, err := repository.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: aws.String(repository.table), Key: key(item.PK, item.SK),
		UpdateExpression:          aws.String("SET #ttl = :expired"),
		ExpressionAttributeNames:  map[string]string{"#ttl": "ttl"},
		ExpressionAttributeValues: map[string]types.AttributeValue{":expired": &types.AttributeValueMemberN{Value: fmt.Sprint(now.Add(-time.Hour).Unix())}},
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := repository.SetHeart(ctx, "user", item.ItemID, false); err != nil {
		t.Fatal(err)
	}
	wantLinkStaysKnown(t, ctx, repository, link, now)
}

func TestItemKnownSaysWhatMatched(t *testing.T) {
	ctx, repository := newIntegrationStore(t)
	putIntegrationFeed(t, ctx, repository, "user", "feed")
	const link = "https://example.com/changes#v1"
	if written, err := repository.PutItem(ctx, linkedItem("first", "feed", link, time.Now())); err != nil || !written {
		t.Fatalf("put = %v, %v", written, err)
	}
	before := userRows(t, ctx, repository, "user")
	for _, test := range []struct {
		name, feedID, itemID, link string
		want                       Known
	}{
		{"the entry itself, matched by both", "feed", "first", link, KnownByID},
		{"the entry under a new link", "feed", "first", "https://example.com/moved", KnownByID},
		{"the link under a new entry ID", "feed", "second", link, KnownByLink},
		{"another fragment", "feed", "second", "https://example.com/changes#v2", NotKnown},
		{"the link in another Feed", "other", "second", link, NotKnown},
		{"an entry without a link", "feed", "second", "", NotKnown},
	} {
		if got, err := repository.ItemKnown(ctx, "user", test.feedID, test.itemID, test.link); err != nil || got != test.want {
			t.Errorf("%s: ItemKnown = %v, %v; want %v", test.name, got, err, test.want)
		}
	}
	if after := userRows(t, ctx, repository, "user"); !reflect.DeepEqual(after, before) {
		t.Fatalf("ItemKnown wrote to the table:\nbefore %v\nafter  %v", before, after)
	}
}
