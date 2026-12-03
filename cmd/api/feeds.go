package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/aws/aws-lambda-go/events"
	"github.com/nuntz/sema/cmd/api/internal/requestsnapshot"
	"github.com/nuntz/sema/internal/connector/reddit"
	"github.com/nuntz/sema/internal/connector/rss"
	"github.com/nuntz/sema/internal/connector/youtube"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/feedstatus"
	"github.com/nuntz/sema/internal/httpx"
	"github.com/nuntz/sema/internal/score"
	"github.com/nuntz/sema/internal/store"
)

var errInvalidFeedTag = errors.New("invalid feed tag")

type feedDiscoverer interface {
	Discover(context.Context, string) ([]domain.FeedCandidate, error)
}

func (s *server) feedRoute(ctx context.Context, user *requestsnapshot.Snapshot, method, suffix, body string) events.APIGatewayV2HTTPResponse {
	if strings.HasSuffix(suffix, "/retry") {
		if method != http.MethodPost {
			return response(http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		}
		return s.retryFeed(ctx, user, strings.TrimSuffix(suffix, "/retry"))
	}
	if suffix == "" || strings.Contains(suffix, "/") {
		return response(http.StatusNotFound, map[string]string{"error": "feed not found"})
	}
	switch method {
	case http.MethodPatch:
		return s.patchFeed(ctx, user, suffix, body)
	case http.MethodDelete:
		return s.deleteFeed(ctx, user, suffix)
	default:
		return response(http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}

func (s *server) discoverFeeds(ctx context.Context, body string) events.APIGatewayV2HTTPResponse {
	var input struct {
		URL string `json:"url"`
	}
	if err := decodeJSON(body, &input); err != nil {
		return badRequest(err)
	}
	if s.discover == nil {
		return s.failure("discover feeds", errors.New("feed discovery is not configured"))
	}
	discoveryContext, cancel := context.WithTimeout(ctx, discoveryTimeout)
	defer cancel()
	candidates, err := s.discover.Discover(discoveryContext, input.URL)
	if errors.Is(err, reddit.ErrEnded) {
		return redditEnded()
	}
	if err != nil {
		return discoveryFailed(discoveryContext, err)
	}
	if candidates == nil {
		candidates = []domain.FeedCandidate{}
	}
	for index := range candidates {
		candidate := &candidates[index]
		badgeURL := candidate.BadgeURL
		if badgeURL == "" {
			badgeURL = candidate.AvatarURL
		}
		candidate.BadgeURL = ""
		candidate.AvatarURL = ""
		if badgeURL == "" || s.media == nil {
			continue
		}
		avatar, avatarErr := s.media.Avatar(discoveryContext, badgeURL)
		if avatarErr != nil {
			continue
		}
		key := store.FaviconKey(domain.FeedID(candidate.FeedURL))
		if putErr := s.store.PutContent(discoveryContext, key, avatar.ContentType, avatar.Bytes); putErr == nil {
			candidate.BadgeURL = s.store.ContentURL(key)
			if candidate.Connector == domain.ConnectorYouTube {
				candidate.AvatarURL = candidate.BadgeURL
			}
		}
	}
	return response(http.StatusOK, map[string]any{"candidates": candidates})
}

func (s *server) addFeed(ctx context.Context, user *requestsnapshot.Snapshot, body string) events.APIGatewayV2HTTPResponse {
	userID := user.UserID()
	var input struct {
		FeedURL       string   `json:"feed_url"`
		FetchInterval *int     `json:"fetch_interval_h"`
		Tags          []string `json:"tags"`
		CustomTitle   string   `json:"custom_title"`
		Connector     string   `json:"connector"`
		Title         string   `json:"title"`
		SiteURL       string   `json:"site_url"`
		AvatarURL     string   `json:"avatar_url"`
		BadgeURL      string   `json:"badge_url"`
	}
	if err := decodeJSON(body, &input); err != nil {
		return badRequest(err)
	}
	if strings.TrimSpace(input.Connector) == domain.ConnectorReddit || reddit.Matches(input.FeedURL) {
		return redditEnded()
	}
	feedURL, err := normalizeFeedURL(input.FeedURL)
	if err != nil {
		return response(http.StatusBadRequest, map[string]string{"error": notWebAddress, "kind": "not_web_address"})
	}
	tags, err := normalizeTags(input.Tags)
	if err != nil {
		return badRequest(err)
	}
	customTitle, err := normalizeTitle(input.CustomTitle)
	if err != nil {
		return badRequest(err)
	}
	now := time.Now().UTC()
	connectorName := strings.TrimSpace(input.Connector)
	if connectorName == "" {
		connectorName = domain.ConnectorRSS
		if youtube.IsFeedURL(feedURL) {
			connectorName = domain.ConnectorYouTube
		}
	}
	if connectorName != domain.ConnectorRSS && connectorName != domain.ConnectorYouTube {
		return badRequest(errors.New("connector must be rss or youtube"))
	}
	if connectorName == domain.ConnectorYouTube && !youtube.IsFeedURL(feedURL) {
		return badRequest(errors.New("youtube connector requires a channel uploads URL"))
	}
	interval := 0
	if input.FetchInterval != nil {
		interval = *input.FetchInterval
		if interval != 1 && interval != 3 && interval != 6 && interval != 24 {
			return badRequest(errors.New("fetch_interval_h must be null, 1, 3, 6, or 24"))
		}
	}
	feedID := domain.FeedID(feedURL)
	discoveredTitle := strings.TrimSpace(input.Title)
	if utf8.RuneCountInString(discoveredTitle) > 200 {
		return badRequest(errors.New("title must be at most 200 characters"))
	}
	siteURL := ""
	if strings.TrimSpace(input.SiteURL) != "" {
		if siteURL, err = normalizeFeedURL(input.SiteURL); err != nil {
			return badRequest(errors.New("site_url must be an absolute HTTP URL"))
		}
	}
	iconKey := ""
	if connectorName == domain.ConnectorYouTube {
		candidateKey := store.FaviconKey(feedID)
		badgeURL := input.BadgeURL
		if badgeURL == "" {
			badgeURL = input.AvatarURL
		}
		if badgeURL == s.store.ContentURL(candidateKey) {
			iconKey = candidateKey
		}
	}
	var existingFeed *domain.Feed
	if existing, getErr := s.store.Feed(ctx, userID, feedID); getErr == nil {
		existingFeed = &existing
	} else if !errors.Is(getErr, store.ErrNotFound) {
		return s.failure("find feed", getErr)
	}
	feed := domain.Feed{
		PK: domain.UserPK(userID), SK: domain.FeedSK(feedID), FeedID: feedID, Connector: connectorName, URL: feedURL,
		Title: discoveredTitle, SiteURL: siteURL, FaviconKey: iconKey,
		CustomTitle: customTitle, Tags: tags, FetchIntervalH: interval,
		NextFetchAt: domain.Timestamp(now), LastStatus: "queued", HistoryStartedAt: domain.Timestamp(now), EffectiveCadenceH: max(interval, 1),
	}
	created := true
	if existingFeed != nil {
		created = false
		feed = *existingFeed
		merged, mergeErr := mergeFeedTags(feed.Tags, tags)
		if mergeErr != nil {
			return badRequest(mergeErr)
		}
		feed.Tags = merged
		if customTitle != "" {
			feed.CustomTitle = customTitle
		}
		if connectorName == domain.ConnectorYouTube {
			feed.Connector = connectorName
			if discoveredTitle != "" {
				feed.Title = discoveredTitle
			}
			if siteURL != "" {
				feed.SiteURL = siteURL
			}
			if iconKey != "" {
				feed.FaviconKey = iconKey
			}
		}
		if !feed.Muted {
			feed.NextFetchAt = domain.Timestamp(now)
			feed.LastStatus = "queued"
		}
	}
	if err := user.SaveFeeds(ctx, feed); err != nil {
		return s.failure("store feed", err)
	}
	if !feed.Muted {
		if err := s.enqueueFeeds(ctx, []domain.FeedMessage{{User: userID, FeedID: feedID}}); err != nil {
			return s.failure("enqueue feed", err)
		}
	}
	status := http.StatusAccepted
	if !created {
		status = http.StatusOK
	}
	return response(status, map[string]any{"feed": publicFeed(s.store, feed), "created": created})
}

func (s *server) patchFeed(ctx context.Context, user *requestsnapshot.Snapshot, feedID, body string) events.APIGatewayV2HTTPResponse {
	userID := user.UserID()
	var input struct {
		CustomTitle    *string         `json:"custom_title"`
		Tags           *[]string       `json:"tags"`
		Muted          *bool           `json:"muted"`
		AlwaysGenerate *bool           `json:"always_generate"`
		HideShorts     *bool           `json:"hide_shorts"`
		FetchInterval  json.RawMessage `json:"fetch_interval_h"`
	}
	if err := decodeJSON(body, &input); err != nil {
		return badRequest(err)
	}
	if input.CustomTitle == nil && input.Tags == nil && input.Muted == nil && input.AlwaysGenerate == nil && input.HideShorts == nil && input.FetchInterval == nil {
		return badRequest(errors.New("at least one feed field is required"))
	}
	feed, err := s.store.Feed(ctx, userID, feedID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return response(http.StatusNotFound, map[string]string{"error": "feed not found"})
		}
		return s.failure("get feed", err)
	}
	wasMuted := feed.Muted
	if input.CustomTitle != nil {
		value, titleErr := normalizeTitle(*input.CustomTitle)
		if titleErr != nil {
			return badRequest(titleErr)
		}
		feed.CustomTitle = value
	}
	if input.Tags != nil {
		value, tagsErr := normalizeTags(*input.Tags)
		if tagsErr != nil {
			return badRequest(tagsErr)
		}
		feed.Tags = value
	}
	if input.FetchInterval != nil {
		var pin *int
		if err := json.Unmarshal(input.FetchInterval, &pin); err != nil {
			return badRequest(err)
		}
		if pin != nil && *pin != 1 && *pin != 3 && *pin != 6 && *pin != 24 {
			return badRequest(errors.New("fetch_interval_h must be null, 1, 3, 6, or 24"))
		}
		feed.FetchIntervalH = 0
		if pin != nil {
			feed.FetchIntervalH = *pin
		}
		domain.UpdateCadence(&feed, time.Now().UTC(), 0)
		if feed.ErrorCount == 0 && feed.RefusedSince == "" {
			feed.NextFetchAt = domain.Timestamp(domain.NextFeedFetch(feedstatus.ScheduleKey(feed), time.Now().UTC(), domain.FeedIntervalHours(feed)))
		}
	}
	if input.Muted != nil {
		if *input.Muted {
			feed = feedstatus.Mute(feed)
		} else if feed.Muted {
			feed = feedstatus.Unmute(feed, time.Now().UTC())
		}
	}
	if input.AlwaysGenerate != nil {
		feed.AlwaysGenerate = *input.AlwaysGenerate
	}
	if input.HideShorts != nil {
		if domain.FeedConnector(feed) != domain.ConnectorYouTube {
			return badRequest(errors.New("hide_shorts is only available for YouTube feeds"))
		}
		feed.HideShorts = *input.HideShorts
	}
	unmuted := wasMuted && !feed.Muted
	if err := user.SaveFeeds(ctx, feed); err != nil {
		return s.failure("update feed", err)
	}
	if unmuted {
		if err := s.enqueueFeeds(ctx, []domain.FeedMessage{{User: userID, FeedID: feedID}}); err != nil {
			return s.failure("enqueue unmuted feed", err)
		}
	}
	feed.Status = feedstatus.Status(feed)
	return response(http.StatusOK, publicFeed(s.store, feed))
}

func (s *server) retryFeed(ctx context.Context, user *requestsnapshot.Snapshot, feedID string) events.APIGatewayV2HTTPResponse {
	userID := user.UserID()
	if feedID == "" {
		return badRequest(errors.New("feed id is required"))
	}
	feed, err := s.store.Feed(ctx, userID, feedID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return response(http.StatusNotFound, map[string]string{"error": "feed not found"})
		}
		return s.failure("get feed", err)
	}
	if feed.Muted {
		return badRequest(errors.New("unmute the feed before retrying"))
	}
	feed = feedstatus.Retry(feed, time.Now().UTC())
	if err := user.SaveFeeds(ctx, feed); err != nil {
		return s.failure("reset feed", err)
	}
	if err := s.enqueueFeeds(ctx, []domain.FeedMessage{{User: userID, FeedID: feedID}}); err != nil {
		return s.failure("enqueue retry", err)
	}
	feed.Status = feedstatus.Status(feed)
	return response(http.StatusAccepted, publicFeed(s.store, feed))
}

func (s *server) exportFeeds(ctx context.Context, user *requestsnapshot.Snapshot) events.APIGatewayV2HTTPResponse {
	shared, _, err := user.Feeds(ctx)
	if err != nil {
		return s.failure("list feeds for export", err)
	}
	feeds := slices.Clone(shared)
	sort.Slice(feeds, func(i, j int) bool { return feeds[i].URL < feeds[j].URL })
	subscriptions := make([]rss.Subscription, 0, len(feeds))
	for _, feed := range feeds {
		title := feed.CustomTitle
		if title == "" {
			title = feed.Title
		}
		subscriptions = append(subscriptions, rss.Subscription{
			Title: title, URL: feed.URL, Tags: feed.Tags, Muted: feed.Muted, IntervalH: feed.FetchIntervalH,
		})
	}
	encoded, err := rss.ExportOPML(subscriptions)
	if err != nil {
		return s.failure("export OPML", err)
	}
	return events.APIGatewayV2HTTPResponse{
		StatusCode: http.StatusOK, Body: string(encoded), Headers: map[string]string{
			"content-type": "text/x-opml; charset=utf-8", "content-disposition": `attachment; filename="sema-feeds.opml"`, "cache-control": "no-store",
		},
	}
}

func (s *server) allowedFeedIDs(ctx context.Context, user *requestsnapshot.Snapshot, rawTag, rawFeed string) (map[string]bool, error) {
	tag := strings.ToLower(strings.TrimSpace(rawTag))
	feedID := strings.TrimSpace(rawFeed)
	if tag != "" && feedID != "" {
		return nil, fmt.Errorf("%w: tag and feed cannot be combined", errInvalidFeedTag)
	}
	if utf8.RuneCountInString(tag) > 32 {
		return nil, fmt.Errorf("%w: tag must be at most 32 characters", errInvalidFeedTag)
	}
	feeds, _, err := user.Feeds(ctx)
	if err != nil {
		return nil, err
	}
	allowed := make(map[string]bool, len(feeds))
	for _, feed := range feeds {
		if feed.Muted {
			continue
		}
		if feedID != "" {
			if feed.FeedID == feedID {
				allowed[feed.FeedID] = true
			}
			continue
		}
		if tag == "__untagged" {
			if len(feed.Tags) == 0 {
				allowed[feed.FeedID] = true
			}
			continue
		}
		if tag == "" || hasTag(feed.Tags, tag) {
			allowed[feed.FeedID] = true
		}
	}
	return allowed, nil
}

func (s *server) applyFeedPresentation(ctx context.Context, user *requestsnapshot.Snapshot, items []domain.Item) error {
	feeds, _, err := user.Feeds(ctx)
	if err != nil {
		return err
	}
	byID := make(map[string]domain.Feed, len(feeds))
	for _, feed := range feeds {
		byID[feed.FeedID] = feed
	}
	for i := range items {
		if feed, ok := byID[items[i].FeedID]; ok {
			items[i] = domain.PresentWithFeed(items[i], feed)
		}
	}
	return nil
}

func normalizeFeedURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.User != nil {
		return "", fmt.Errorf("feed_url must be an absolute HTTP URL")
	}
	parsed.Fragment = ""
	return parsed.String(), nil
}

func normalizeTitle(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if utf8.RuneCountInString(value) > 200 {
		return "", errors.New("custom_title must be at most 200 characters")
	}
	return value, nil
}

func normalizeTags(raw []string) ([]string, error) {
	result := make([]string, 0, len(raw))
	seen := make(map[string]bool)
	for _, item := range raw {
		tag := strings.ToLower(strings.TrimSpace(item))
		if tag == "" {
			continue
		}
		if utf8.RuneCountInString(tag) > 32 {
			return nil, fmt.Errorf("tag %q must be at most 32 characters", tag)
		}
		if !seen[tag] {
			seen[tag] = true
			result = append(result, tag)
		}
	}
	if len(result) > 10 {
		return nil, errors.New("a feed may have at most 10 tags")
	}
	sort.Strings(result)
	return result, nil
}

func mergeFeedTags(first, second []string) ([]string, error) {
	return normalizeTags(append(append([]string{}, first...), second...))
}

func hasTag(tags []string, wanted string) bool {
	for _, tag := range tags {
		if strings.EqualFold(tag, wanted) {
			return true
		}
	}
	return false
}

func publicFeed(repository interface{ ContentURL(string) string }, feed domain.Feed) domain.Feed {
	feed.Connector = domain.FeedConnector(feed)
	feed.FaviconKey = repository.ContentURL(feed.FaviconKey)
	feed.EffectiveCadenceH = domain.FeedIntervalHours(feed)
	if feed.FetchIntervalH != 0 {
		pin := feed.FetchIntervalH
		feed.CadencePin = &pin
	}
	feed.LinkFeed = domain.IsLinkFeed(feed)
	feed.FetchIntervalH = feed.EffectiveCadenceH
	if feed.Tags == nil {
		feed.Tags = []string{}
	}
	sort.Strings(feed.Tags)
	if feed.LastError == "" && feed.ErrorCount > 0 {
		feed.LastError = feed.LastStatus
	}
	feed.Status = feedstatus.Status(feed)
	return feed
}

func (s *server) decorateFeeds(ctx context.Context, userID string, feeds []domain.Feed) error {
	decorateExtraction(feeds)
	model, modelErr := s.store.Model(ctx, userID)
	if modelErr != nil && !errors.Is(modelErr, score.ErrModelNotFound) {
		return modelErr
	}
	for i := range feeds {
		feeds[i] = publicFeed(s.store, feeds[i])
		if modelErr == nil {
			feeds[i].Prior = model.FeedPrior[feeds[i].FeedID]
			feeds[i].PriorSignals = model.FeedSignalCount[feeds[i].FeedID]
		}
	}
	return nil
}

// These counters are lifetime-to-date. TTL expiration is asynchronous and
// cannot atomically decrement them, so the API deliberately labels item totals
// as ingested rather than retained/current-window counts.
func decorateExtraction(feeds []domain.Feed) {
	for i := range feeds {
		expected := max(0, feeds[i].ItemCount-feeds[i].LinkItemCount)
		if expected > 0 {
			successes := max(0, expected-feeds[i].ExtractionFailures)
			rate := float64(successes) / float64(expected)
			average := feeds[i].ExtractionQualityTotal / float64(expected)
			feeds[i].ExtractionRate = &rate
			feeds[i].AverageQuality = &average
		}
	}
}

// redditEnded refuses a Reddit address wherever a Feed could be added from
// one, with a stable kind the web app keys its explanation on (ADR 0009).
func redditEnded() events.APIGatewayV2HTTPResponse {
	return response(http.StatusUnprocessableEntity, map[string]string{"error": reddit.EndedExplanation, "kind": reddit.EndedKind})
}

const (
	// discoveryTimeout bounds a whole discovery, page and probes together.
	discoveryTimeout = 14 * time.Second
	// discoveryFetchTimeout bounds each request discovery makes.
	discoveryFetchTimeout = 4 * time.Second
)

const notWebAddress = "Sema reads only web addresses (http or https)."

// discoveryFailed says why a discovery failed in plain words, with a stable
// kind, rather than the Go error behind it (#163). Any other failure keeps
// the error's own text.
func discoveryFailed(ctx context.Context, err error) events.APIGatewayV2HTTPResponse {
	failure := func(message, kind string) events.APIGatewayV2HTTPResponse {
		return response(http.StatusUnprocessableEntity, map[string]string{"error": message, "kind": kind})
	}
	var status *httpx.StatusError
	var network net.Error
	switch {
	case errors.As(err, &status):
		return failure(answeredStatus(status.StatusCode), "http_status")
	case errors.Is(err, httpx.ErrNotHTTPURL):
		return failure(notWebAddress, "not_web_address")
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return failure(didntAnswerWithin(discoveryTimeout), "timeout")
	case errors.As(err, &network) && network.Timeout():
		return failure(didntAnswerWithin(discoveryFetchTimeout), "timeout")
	}
	return response(http.StatusUnprocessableEntity, map[string]string{"error": err.Error()})
}

// answeredStatus names a status code with its reason phrase where Go knows
// one: "That address answered 404 Not Found.", "That address answered 520.".
func answeredStatus(code int) string {
	if phrase := http.StatusText(code); phrase != "" {
		return fmt.Sprintf("That address answered %d %s.", code, phrase)
	}
	return fmt.Sprintf("That address answered %d.", code)
}

// didntAnswerWithin says the site ran out the given time.
func didntAnswerWithin(limit time.Duration) string {
	return fmt.Sprintf("The site didn't answer within %d seconds.", int(limit.Seconds()))
}
