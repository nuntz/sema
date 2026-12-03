package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/aws/aws-lambda-go/events"
	"github.com/nuntz/sema/cmd/api/internal/requestsnapshot"
	"github.com/nuntz/sema/internal/connector"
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
	if strings.TrimSpace(input.URL) == "" {
		return refused(http.StatusUnprocessableEntity, errAddressMissing)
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
		return discoveryFailed(discoveryContext, input.URL, err)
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
		return badRequest(err)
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
	// The feed names itself, so a long title is cut, not refused.
	discoveredTitle := truncateTitle(input.Title)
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

// normalizeFeedURL accepts an absolute http or https address with a host and
// no credentials, refusing anything else in words that say which (#163).
func normalizeFeedURL(raw string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	switch {
	case err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https"):
		return "", errNotWebAddress
	case parsed.User != nil:
		return "", errAddressCredentials
	case parsed.Host == "":
		return "", errAddressNoHost
	}
	parsed.Fragment = ""
	return parsed.String(), nil
}

// truncateTitle keeps the first maxTitleRunes of a title the user didn't
// type, such as a feed's own name or one carried in from another reader.
func truncateTitle(raw string) string {
	value := strings.TrimSpace(raw)
	if utf8.RuneCountInString(value) <= maxTitleRunes {
		return value
	}
	return strings.TrimSpace(string([]rune(value)[:maxTitleRunes]))
}

func normalizeTitle(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if utf8.RuneCountInString(value) > maxTitleRunes {
		return "", errTitleTooLong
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
		if utf8.RuneCountInString(tag) > maxTagRunes {
			return nil, errTagTooLong
		}
		if !seen[tag] {
			seen[tag] = true
			result = append(result, tag)
		}
	}
	if len(result) > maxFeedTags {
		return nil, errTooManyTags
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
	return refused(http.StatusUnprocessableEntity, &refusal{reddit.EndedExplanation, reddit.EndedKind})
}

const (
	// discoveryTimeout bounds a whole discovery, page and probes together.
	discoveryTimeout = 14 * time.Second
	// discoveryFetchTimeout bounds each request discovery makes.
	discoveryFetchTimeout = 4 * time.Second
)

// The limits a Feed's Tags and title keep to; the web app's Tag editor
// states the Tag ones (tagRefusal in web/src/ui/feed-facts.ts).
const (
	maxFeedTags   = 10
	maxTagRunes   = 32
	maxTitleRunes = 200
)

// The stable kinds a refusal carries, beside reddit.EndedKind, so the web app
// can tell refusals apart without reading their words (#163).
const (
	addressMissingKind     = "address_missing"
	notWebAddressKind      = "not_web_address"
	addressCredentialsKind = "address_has_credentials"
	addressMissingHostKind = "address_missing_host"
	httpStatusKind         = "http_status"
	timeoutKind            = "timeout"
	unknownHostKind        = "unknown_host"
	insecureConnectionKind = "insecure_connection"
	unreachableKind        = "unreachable"
	notAFeedKind           = "not_a_feed"
	discoveryFailedKind    = "discovery_failed"
	tagTooLongKind         = "tag_too_long"
	tooManyTagsKind        = "too_many_tags"
	titleTooLongKind       = "title_too_long"
)

// refusal is a request Sema turns down, in plain words with a stable kind.
type refusal struct{ message, kind string }

func (r *refusal) Error() string { return r.message }

// refused answers a refusal as its {error, kind} body.
func refused(status int, r *refusal) events.APIGatewayV2HTTPResponse {
	return response(status, map[string]string{"error": r.message, "kind": r.kind})
}

var (
	errAddressMissing     = &refusal{"Enter the address of a site or feed.", addressMissingKind}
	errNotWebAddress      = &refusal{"Sema reads only web addresses (http or https).", notWebAddressKind}
	errAddressCredentials = &refusal{"Use an address without a username or password.", addressCredentialsKind}
	errAddressNoHost      = &refusal{"That address is missing its site name.", addressMissingHostKind}
	errTagTooLong         = &refusal{fmt.Sprintf("Keep a Tag to %d characters.", maxTagRunes), tagTooLongKind}
	errTooManyTags        = &refusal{fmt.Sprintf("A Feed carries up to %d Tags.", maxFeedTags), tooManyTagsKind}
	errTitleTooLong       = &refusal{fmt.Sprintf("Keep a title to %d characters.", maxTitleRunes), titleTooLongKind}
)

// addressRefusal says why discovery refused rawURL as an address: what
// normalizeFeedURL says of it, a bare host read as https.
func addressRefusal(rawURL string) *refusal {
	address := strings.TrimSpace(rawURL)
	if !strings.Contains(address, "://") {
		address = "https://" + address
	}
	var reason *refusal
	if _, err := normalizeFeedURL(address); errors.As(err, &reason) {
		return reason
	}
	return errNotWebAddress
}

// discoveryFailed says why a discovery of rawURL failed in plain words, with
// a stable kind, rather than the Go error behind it (#163).
func discoveryFailed(ctx context.Context, rawURL string, err error) events.APIGatewayV2HTTPResponse {
	failure := func(message, kind string) events.APIGatewayV2HTTPResponse {
		return refused(http.StatusUnprocessableEntity, &refusal{message, kind})
	}
	var status *httpx.StatusError
	var network net.Error
	var dns *net.DNSError
	switch {
	case errors.As(err, &status):
		return failure(answeredStatus(status.StatusCode), httpStatusKind)
	case errors.Is(err, httpx.ErrNotHTTPURL):
		return refused(http.StatusUnprocessableEntity, addressRefusal(rawURL))
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return failure(didntAnswerWithin(discoveryTimeout), timeoutKind)
	case errors.As(err, &network) && network.Timeout():
		return failure(didntAnswerWithin(discoveryFetchTimeout), timeoutKind)
	case errors.As(err, &dns):
		return failure("Sema couldn't find that host.", unknownHostKind)
	case insecureConnection(err):
		return failure("Sema couldn't make a secure connection to that address.", insecureConnectionKind)
	case unreachable(err):
		return failure("Sema couldn't reach that address.", unreachableKind)
	case errors.Is(err, connector.ErrNotAFeed):
		return failure("That address didn't return a feed Sema can read.", notAFeedKind)
	}
	slog.Warn("discover feeds", "error", err)
	return failure("Sema couldn't read that address.", discoveryFailedKind)
}

// insecureConnection reports a TLS handshake or certificate failure.
func insecureConnection(err error) bool {
	var verification *tls.CertificateVerificationError
	var record tls.RecordHeaderError
	var alert tls.AlertError
	var authority x509.UnknownAuthorityError
	var hostname x509.HostnameError
	var invalid x509.CertificateInvalidError
	return errors.As(err, &verification) || errors.As(err, &record) || errors.As(err, &alert) ||
		errors.As(err, &authority) || errors.As(err, &hostname) || errors.As(err, &invalid)
}

// unreachable reports a connection the site's host refused or never let
// through, or an address Sema doesn't fetch from.
func unreachable(err error) bool {
	return errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.ECONNRESET) ||
		errors.Is(err, syscall.EHOSTUNREACH) || errors.Is(err, syscall.ENETUNREACH) ||
		errors.Is(err, httpx.ErrBlockedAddress)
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
