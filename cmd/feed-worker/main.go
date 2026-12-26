package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-lambda-go/lambda"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	"github.com/aws/aws-sdk-go-v2/service/sqs/types"
	"github.com/nuntz/sema/internal/connector"
	rssconnector "github.com/nuntz/sema/internal/connector/rss"
	youtubeconnector "github.com/nuntz/sema/internal/connector/youtube"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/feedstatus"
	"github.com/nuntz/sema/internal/httpx"
	"github.com/nuntz/sema/internal/media"
	"github.com/nuntz/sema/internal/observability"
	"github.com/nuntz/sema/internal/store"
)

type handler struct {
	store      feedStore
	connectors map[string]connector.Connector
	shorts     shortsDetector
	media      *media.Processor
	queue      queueAPI
	itemsURL   string
	emit       func(map[string]float64, map[string]string)
}

type queueAPI interface {
	SendMessageBatch(context.Context, *sqs.SendMessageBatchInput, ...func(*sqs.Options)) (*sqs.SendMessageBatchOutput, error)
}

type shortsDetector interface {
	IsShort(context.Context, string) bool
}

type feedStore interface {
	Feed(context.Context, string, string) (domain.Feed, error)
	PutFeed(context.Context, domain.Feed) error
	ItemKnown(ctx context.Context, userID, feedID, itemID, link string) (store.Known, error)
	PutContent(context.Context, string, string, []byte) error
}

func (h *handler) run(ctx context.Context, event events.SQSEvent) (events.SQSEventResponse, error) {
	failures := make(chan events.SQSBatchItemFailure, len(event.Records))
	var group sync.WaitGroup
	for _, record := range event.Records {
		group.Add(1)
		go func(record events.SQSMessage) {
			defer group.Done()
			if err := h.process(ctx, record.Body); err != nil {
				var message domain.FeedMessage
				_ = json.Unmarshal([]byte(record.Body), &message)
				slog.Error("feed failed", "message_id", record.MessageId, "user", message.User, "feed_id", message.FeedID, "error", err)
				failures <- events.SQSBatchItemFailure{ItemIdentifier: record.MessageId}
			}
		}(record)
	}
	group.Wait()
	close(failures)
	response := events.SQSEventResponse{}
	for failure := range failures {
		response.BatchItemFailures = append(response.BatchItemFailures, failure)
	}
	return response, nil
}

func (h *handler) process(ctx context.Context, body string) error {
	var message domain.FeedMessage
	if err := json.Unmarshal([]byte(body), &message); err != nil {
		return fmt.Errorf("decode message: %w", err)
	}
	feed, err := h.store.Feed(ctx, message.User, message.FeedID)
	if err != nil {
		return err
	}
	if feed.Muted {
		slog.InfoContext(ctx, "skipping muted feed", "user", message.User, "feed_id", message.FeedID)
		return nil
	}
	implementation, ok := h.connectors[domain.FeedConnector(feed)]
	if !ok {
		return fmt.Errorf("unknown feed connector %q", domain.FeedConnector(feed))
	}
	started := time.Now().UTC()
	result, err := implementation.Fetch(ctx, feed)
	if err != nil {
		var refused bool
		feed, refused = feedstatus.AfterFetch(feed, result, err, started)

		if storeErr := h.persistFeed(ctx, message.User, feed); storeErr != nil {
			return fmt.Errorf("fetch: %v; update failure: %w", err, storeErr)
		}
		if refused {
			host, _ := url.Parse(feed.URL)
			var statusErr *connector.HTTPStatusError
			errors.As(err, &statusErr)
			slog.WarnContext(ctx, "feed refused", "user", message.User, "feed_id", message.FeedID, "connector", domain.FeedConnector(feed), "host", host.Hostname(), "status", statusErr.StatusCode, "refusals", 1, "next_fetch_at", feed.NextFetchAt)
		} else {
			slog.WarnContext(ctx, "feed fetch failed", "user", message.User, "feed_id", message.FeedID, "error", err, "next_fetch_at", feed.NextFetchAt)
			h.emitMetrics(map[string]float64{"FeedsFailed": 1}, nil)
		}
		return nil
	}
	if result.NotModified {
		feed, _ = feedstatus.AfterFetch(feed, result, nil, started)
		h.emitMetrics(map[string]float64{"FeedsNotModified": 1}, nil)
		return h.persistFeed(ctx, message.User, feed)
	}

	messages := make([]domain.ItemMessage, 0, len(result.Entries))
	// The item worker writes the link markers later, so links queued in this
	// fetch are tracked here. Only a queued entry claims its link (ADR 0008).
	queuedLinks := map[string]bool{}
	for _, entry := range result.Entries {
		if domain.LiveWindowTTL(entry.Published) <= started.Unix() {
			continue
		}
		itemID := domain.ItemID(feed.FeedID, entry.GUID, entry.URL)
		known, err := h.store.ItemKnown(ctx, message.User, message.FeedID, itemID, entry.URL)
		if err != nil {
			return err
		}
		if known == store.KnownByID {
			continue
		}
		if known == store.KnownByLink || queuedLinks[entry.URL] {
			h.reportRepublishedByLink(ctx, message, itemID, entry.URL)
			continue
		}
		if feed.HideShorts && entry.VideoID != "" && h.shorts != nil {
			entry.IsShort = h.shorts.IsShort(ctx, entry.VideoID)
			if entry.IsShort {
				continue
			}
		}
		if entry.URL != "" {
			queuedLinks[entry.URL] = true
		}
		messages = append(messages, domain.ItemMessage{
			User: message.User, FeedID: message.FeedID, ItemID: itemID, URL: entry.URL, LinkItem: entry.LinkItem, Title: entry.Title,
			SummaryRaw: truncateBytes(entry.SummaryRaw, 20<<10), ContentRaw: truncateBytes(entry.ContentRaw, 200<<10),
			Author: entry.Author, PublishedTS: domain.Timestamp(entry.Published), DisplayDate: entry.DisplayDate, EnclosureURLs: entry.Enclosures,
			MediaType: videoMediaType(entry.VideoID), VideoID: entry.VideoID, IsShort: entry.IsShort,
		})
	}
	if err := h.enqueue(ctx, messages); err != nil {
		return err
	}
	if result.Title != "" {
		feed.Title = result.Title
	}
	if result.SiteURL != "" {
		feed.SiteURL = result.SiteURL
	}
	if result.ETag != "" {
		feed.ETag = result.ETag
	}
	if result.Modified != "" {
		feed.LastModified = result.Modified
	}
	if feed.FaviconKey == "" && h.media != nil {
		var icon media.Image
		var iconErr error
		if feed.AvatarURL != "" {
			icon, iconErr = h.media.Avatar(ctx, feed.AvatarURL)
		} else if feed.SiteURL != "" {
			icon, iconErr = h.media.Favicon(ctx, feed.SiteURL)
		} else {
			iconErr = errors.New("feed has no icon source")
		}
		if iconErr == nil {
			key := store.FaviconKey(feed.FeedID)
			if putErr := h.store.PutContent(ctx, key, icon.ContentType, icon.Bytes); putErr == nil {
				feed.FaviconKey = key
			}
		}
	}
	domain.UpdateCadence(&feed, started, len(messages))
	feed, _ = feedstatus.AfterFetch(feed, result, nil, started)

	slog.Info("feed fetched", "user", message.User, "feed_id", message.FeedID, "items_enqueued", len(messages))
	h.emitMetrics(map[string]float64{"FeedsFetched": 1, "ItemsEnqueued": float64(len(messages))}, nil)
	return h.persistFeed(ctx, message.User, feed)
}

// reportRepublishedByLink records an entry skipped because its Feed has already
// served its link under another entry ID. A Feed that gives every entry one
// link keeps only its first, and this is how that shows (#236).
func (h *handler) reportRepublishedByLink(ctx context.Context, message domain.FeedMessage, itemID, link string) {
	slog.InfoContext(ctx, "republished entry skipped by its link", "user", message.User, "feed_id", message.FeedID, "item_id", itemID, "url", link)
	h.emitMetrics(map[string]float64{"RepublishedByLink": 1}, map[string]string{"FeedID": message.FeedID, "ItemID": itemID})
}

func (h *handler) emitMetrics(metrics map[string]float64, fields map[string]string) {
	if h.emit != nil {
		h.emit(metrics, fields)
		return
	}
	observability.Emit(metrics, fields)
}

// persistFeed keeps user-managed fields from a concurrent drawer edit. It also
// prevents a fetch that was already in flight from recreating a removed feed.
func (h *handler) persistFeed(ctx context.Context, userID string, fetched domain.Feed) error {
	current, err := h.store.Feed(ctx, userID, fetched.FeedID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil
		}
		return err
	}
	if current.URL != fetched.URL {
		return nil
	}
	fetched.CustomTitle = current.CustomTitle
	fetched.Tags = current.Tags
	fetched.Muted = current.Muted
	fetched.HideShorts = current.HideShorts
	fetched.AlwaysGenerate = current.AlwaysGenerate
	fetched.Connector = current.Connector
	fetched.AvatarURL = current.AvatarURL
	if (current.FetchIntervalH != fetched.FetchIntervalH || current.HistoryStartedAt != fetched.HistoryStartedAt) && fetched.ErrorCount == 0 && fetched.RefusedSince == "" {
		fetched.HistoryStartedAt = current.HistoryStartedAt
		fetched.FetchIntervalH = current.FetchIntervalH
		if lastFetch, parseErr := time.Parse(time.RFC3339Nano, fetched.LastFetchAt); parseErr == nil {
			domain.UpdateCadence(&fetched, lastFetch, 0)
			fetched.NextFetchAt = domain.Timestamp(domain.NextFeedFetch(feedstatus.ScheduleKey(fetched), lastFetch, domain.FeedIntervalHours(fetched)))
		}
	}
	fetched.FetchIntervalH = current.FetchIntervalH
	fetched.HistoryStartedAt = current.HistoryStartedAt
	return h.store.PutFeed(ctx, fetched)
}

func videoMediaType(videoID string) string {
	if videoID != "" {
		return "video"
	}
	return ""
}

func (h *handler) enqueue(ctx context.Context, messages []domain.ItemMessage) error {
	for offset := 0; offset < len(messages); offset += 10 {
		end := min(offset+10, len(messages))
		entries := make([]types.SendMessageBatchRequestEntry, 0, end-offset)
		for i, message := range messages[offset:end] {
			body, err := json.Marshal(message)
			if err != nil {
				return err
			}
			if len(body) > 250<<10 {
				shrinkBy := len(body) - (249 << 10)
				message.ContentRaw = truncateBytes(message.ContentRaw, max(0, len(message.ContentRaw)-shrinkBy))
				body, err = json.Marshal(message)
				if err != nil || len(body) > 250<<10 {
					return fmt.Errorf("item %s exceeds the SQS message limit", message.ItemID)
				}
			}
			entries = append(entries, types.SendMessageBatchRequestEntry{Id: aws.String(fmt.Sprintf("item-%d", offset+i)), MessageBody: aws.String(string(body))})
		}
		response, err := h.queue.SendMessageBatch(ctx, &sqs.SendMessageBatchInput{QueueUrl: aws.String(h.itemsURL), Entries: entries})
		if err != nil {
			return err
		}
		if len(response.Failed) > 0 {
			return fmt.Errorf("failed to enqueue %d items: %s", len(response.Failed), aws.ToString(response.Failed[0].Message))
		}
	}
	return nil
}

func truncateBytes(value string, maxBytes int) string {
	if len(value) <= maxBytes {
		return value
	}
	value = value[:maxBytes]
	for !utf8.ValidString(value) {
		value = value[:len(value)-1]
	}
	return value
}

// registeredConnectors are the Connectors the worker can fetch. A Feed whose
// Connector is missing here fails, so a Connector leaves only after its Feeds
// are gone.
func registeredConnectors(client *httpx.Client) map[string]connector.Connector {
	return map[string]connector.Connector{
		domain.ConnectorRSS: rssconnector.New(client), domain.ConnectorYouTube: youtubeconnector.New(client),
	}
}

// newFeedClient returns the client that fetches Feeds. Some healthy Feeds need
// more than 15 s to answer (#170); 25 s leaves 35 s of the worker's 60 s for the
// work after the fetch.
func newFeedClient() *httpx.Client {
	return httpx.New(25*time.Second, 5<<20)
}

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	repository, config, err := store.FromEnv(context.Background())
	if err != nil {
		panic(err)
	}
	itemsURL := os.Getenv("ITEMS_QUEUE_URL")
	if itemsURL == "" {
		panic("ITEMS_QUEUE_URL is required")
	}
	// Videos are checked one after another, so a slow check must not take as long
	// as a slow Feed.
	shortsHTTP := httpx.New(15*time.Second, 5<<20)
	mediaHTTP := httpx.New(15*time.Second, media.MaxDownloadBytes)
	h := &handler{
		store: repository, connectors: registeredConnectors(newFeedClient()),
		shorts: youtubeconnector.NewShortsDetector(shortsHTTP), media: media.New(mediaHTTP),
		queue: sqs.NewFromConfig(config), itemsURL: itemsURL,
	}
	lambda.Start(h.run)
}
