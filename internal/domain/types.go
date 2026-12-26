package domain

import (
	"strings"
	"time"
)

const (
	Retention       = 7 * 24 * time.Hour
	MaxSummaryRunes = 400
	TimeLayout      = "2006-01-02T15:04:05.000000000Z"
)

type Order string

const (
	OrderChrono   Order = "chrono"
	OrderInterest Order = "interest"
)

type User struct {
	PK               string `dynamodbav:"PK" json:"-"`
	SK               string `dynamodbav:"SK" json:"-"`
	Email            string `dynamodbav:"email,omitempty" json:"email"`
	CreatedAt        string `dynamodbav:"created_at" json:"created_at"`
	OrderPref        Order  `dynamodbav:"order_pref" json:"order_pref"`
	TagPref          string `dynamodbav:"tag_pref,omitempty" json:"tag_pref,omitempty"`
	FeedPref         string `dynamodbav:"feed_pref,omitempty" json:"feed_pref,omitempty"`
	InterestPosition string `dynamodbav:"interest_position,omitempty" json:"interest_position,omitempty"`
	HeartCount       int    `dynamodbav:"heart_count" json:"heart_count"`
	SignalCount      int    `dynamodbav:"signal_count" json:"signal_count"`
}

type Feed struct {
	HistoryStartedAt  string         `dynamodbav:"history_started_at,omitempty" json:"-"`
	PublishHistory    map[string]int `dynamodbav:"publish_history,omitempty" json:"-"`
	EffectiveCadenceH int            `dynamodbav:"effective_cadence_h,omitempty" json:"effective_cadence_h"`
	RefusedSince      string         `dynamodbav:"refused_since,omitempty" json:"refused_since,omitempty"`
	BodyOutcomes      string         `dynamodbav:"body_outcomes,omitempty" json:"-"`
	LinkItemCount     int            `dynamodbav:"link_item_count,omitempty" json:"link_item_count"`
	LinkFeed          bool           `dynamodbav:"-" json:"link_feed"`
	CadencePin        *int           `dynamodbav:"-" json:"cadence_pin_h"`

	PK             string   `dynamodbav:"PK" json:"-"`
	SK             string   `dynamodbav:"SK" json:"-"`
	GSI1PK         string   `dynamodbav:"gsi1pk,omitempty" json:"-"`
	FeedID         string   `dynamodbav:"feed_id" json:"feed_id"`
	Connector      string   `dynamodbav:"connector" json:"connector"`
	URL            string   `dynamodbav:"url" json:"url"`
	SiteURL        string   `dynamodbav:"site_url,omitempty" json:"site_url,omitempty"`
	Title          string   `dynamodbav:"title,omitempty" json:"title,omitempty"`
	CustomTitle    string   `dynamodbav:"custom_title,omitempty" json:"custom_title,omitempty"`
	Tags           []string `dynamodbav:"tags,stringset,omitempty" json:"tags"`
	Muted          bool     `dynamodbav:"muted,omitempty" json:"muted"`
	HideShorts     bool     `dynamodbav:"hide_shorts,omitempty" json:"hide_shorts"`
	AlwaysGenerate bool     `dynamodbav:"always_generate,omitempty" json:"always_generate"`
	FetchIntervalH int      `dynamodbav:"fetch_interval_h,omitempty" json:"fetch_interval_h"`
	FaviconKey     string   `dynamodbav:"favicon_key,omitempty" json:"favicon_url,omitempty"`
	AvatarURL      string   `dynamodbav:"avatar_url,omitempty" json:"-"`
	ETag           string   `dynamodbav:"etag,omitempty" json:"-"`
	LastModified   string   `dynamodbav:"last_modified,omitempty" json:"-"`
	LastFetchAt    string   `dynamodbav:"last_fetch_at,omitempty" json:"last_fetch_at,omitempty"`
	LastStatus     string   `dynamodbav:"last_status,omitempty" json:"last_status,omitempty"`
	LastError      string   `dynamodbav:"last_error,omitempty" json:"last_error,omitempty"`
	ErrorCount     int      `dynamodbav:"error_count" json:"error_count"`
	NextFetchAt    string   `dynamodbav:"next_fetch_at" json:"next_fetch_at"`
	// Ingest counters are lifetime-to-date because DynamoDB TTL expiration does
	// not provide a reliable synchronous decrement path.
	ItemCount              int      `dynamodbav:"item_count,omitempty" json:"item_count"`
	ExtractionFailures     int      `dynamodbav:"extraction_failures,omitempty" json:"-"`
	MediaFailures          int      `dynamodbav:"media_failures,omitempty" json:"-"`
	ExtractionQualityTotal float64  `dynamodbav:"extraction_quality_total,omitempty" json:"-"`
	ExtractionSample       int      `dynamodbav:"extraction_sample,omitempty" json:"extraction_sample"`
	Prior                  float64  `dynamodbav:"-" json:"prior"`
	PriorSignals           int      `dynamodbav:"-" json:"prior_signals"`
	Status                 string   `dynamodbav:"-" json:"status"`
	ExtractionRate         *float64 `dynamodbav:"-" json:"extraction_success_rate,omitempty"`
	AverageQuality         *float64 `dynamodbav:"-" json:"average_extract_quality,omitempty"`
}

// FeedItemCount describes the retained live window rather than the lifetime
// ingest counters stored on Feed.
type FeedItemCount struct {
	All    int `json:"all"`
	Unread int `json:"unread"`
}

// LiveItemEntry is one live Item as the live Item index holds it: which Feed
// it came from, when it was fetched and when it Expires (TTL, Unix seconds).
type LiveItemEntry struct {
	ItemID    string `dynamodbav:"item_id"`
	FeedID    string `dynamodbav:"feed_id"`
	FetchedTS string `dynamodbav:"fetched_ts"`
	TTL       int64  `dynamodbav:"ttl"`
}

const (
	ConnectorRSS     = "rss"
	ConnectorReddit  = "reddit"
	ConnectorYouTube = "youtube"
)

// FeedConnector preserves the writers-first rollout for rows created before
// the connector attribute existed.
func FeedConnector(feed Feed) string {
	if strings.TrimSpace(feed.Connector) == "" {
		return ConnectorRSS
	}
	return feed.Connector
}

// PresentWithFeed returns item as it is served while its Feed exists: it
// borrows the Feed's connector, its displayed title (custom title first) and
// its favicon, keeping the Item's own title and favicon where the Feed has
// none. The API applies it to every Item it serves, and
// backfill-remove-reddit-feeds writes it onto Kept Items before removing
// their Feed (ADR 0009).
func PresentWithFeed(item Item, feed Feed) Item {
	if title := feed.CustomTitle; title != "" {
		item.FeedTitle = title
	} else if feed.Title != "" {
		item.FeedTitle = feed.Title
	}
	if feed.FaviconKey != "" {
		item.FaviconKey = feed.FaviconKey
	}
	item.Connector = FeedConnector(feed)
	return item
}

const (
	SummarySourceFeed      = "feed"
	SummarySourceBody      = "body"
	SummarySourceGenerated = "generated"
)

type Why struct {
	Title     string `dynamodbav:"title,omitempty" json:"title,omitempty"`
	FeedTitle string `dynamodbav:"feed_title,omitempty" json:"feed_title,omitempty"`
	Image     bool   `dynamodbav:"image,omitempty" json:"image,omitempty"`
}

type MediaVariant struct {
	Key    string `dynamodbav:"key" json:"url"`
	Width  int    `dynamodbav:"width" json:"width"`
	Height int    `dynamodbav:"height" json:"height"`
}

type Item struct {
	LinkItem           bool   `dynamodbav:"link_item,omitempty" json:"link_item,omitempty"`
	RecordBodyOutcome  bool   `dynamodbav:"-" json:"-"`
	BodyOutcomesBefore string `dynamodbav:"-" json:"-"`

	PK         string `dynamodbav:"PK" json:"-"`
	SK         string `dynamodbav:"SK" json:"-"`
	FeedPK     string `dynamodbav:"feed_pk" json:"-"`
	ItemID     string `dynamodbav:"item_id" json:"item_id"`
	StoryID    string `dynamodbav:"story_id,omitempty" json:"story_id,omitempty"`
	FeedID     string `dynamodbav:"feed_id" json:"feed_id"`
	FeedTitle  string `dynamodbav:"feed_title,omitempty" json:"feed_title,omitempty"`
	Connector  string `dynamodbav:"connector,omitempty" json:"connector"`
	FaviconKey string `dynamodbav:"favicon_key,omitempty" json:"favicon_url,omitempty"`
	// FeedURL and FeedTags are the removed Feed's URL and Tags, frozen onto a
	// Kept Item by backfill-remove-reddit-feeds so Send can still fill them
	// (ADR 0009). Nothing else writes them, and Send reads them only when the
	// Feed is gone.
	FeedURL           string         `dynamodbav:"feed_url,omitempty" json:"-"`
	FeedTags          []string       `dynamodbav:"feed_tags,stringset,omitempty" json:"-"`
	URL               string         `dynamodbav:"url" json:"url"`
	ExternalURL       string         `dynamodbav:"external_url,omitempty" json:"external_url,omitempty"`
	PostType          string         `dynamodbav:"post_type,omitempty" json:"post_type,omitempty"`
	Title             string         `dynamodbav:"title" json:"title"`
	Summary           string         `dynamodbav:"summary,omitempty" json:"summary,omitempty"`
	SearchText        string         `dynamodbav:"search_text,omitempty" json:"-"`
	SummarySource     string         `dynamodbav:"summary_source,omitempty" json:"summary_source"`
	Description       string         `dynamodbav:"description,omitempty" json:"description,omitempty"`
	Author            string         `dynamodbav:"author,omitempty" json:"author,omitempty"`
	DisplayDate       string         `dynamodbav:"display_date,omitempty" json:"display_date,omitempty"`
	PublishedTS       string         `dynamodbav:"published_ts" json:"published_ts"`
	FetchedTS         string         `dynamodbav:"fetched_ts" json:"fetched_ts"`
	MediaKey          string         `dynamodbav:"media_key,omitempty" json:"media_url,omitempty"`
	MediaVariants     []MediaVariant `dynamodbav:"media_variants,omitempty" json:"media_variants,omitempty"`
	MediaSourceURL    string         `dynamodbav:"media_source_url,omitempty" json:"-"`
	MediaW            int            `dynamodbav:"media_w,omitempty" json:"media_w,omitempty"`
	MediaH            int            `dynamodbav:"media_h,omitempty" json:"media_h,omitempty"`
	MediaType         string         `dynamodbav:"media_type,omitempty" json:"media_type,omitempty"`
	VideoID           string         `dynamodbav:"video_id,omitempty" json:"video_id,omitempty"`
	IsShort           bool           `dynamodbav:"is_short,omitempty" json:"is_short,omitempty"`
	BodyKey           string         `dynamodbav:"body_key,omitempty" json:"body_url,omitempty"`
	HasBody           bool           `dynamodbav:"has_body" json:"has_body"`
	ExtractQuality    float64        `dynamodbav:"extract_quality" json:"extract_quality"`
	Score             float64        `dynamodbav:"score" json:"score"`
	UnreadPK          string         `dynamodbav:"unread_pk,omitempty" json:"-"` // present only while unread; keys unread-by-score
	Size              string         `dynamodbav:"size" json:"size"`
	Vector            []byte         `dynamodbav:"vector,omitempty" json:"-"`
	ModelVersion      string         `dynamodbav:"model_version,omitempty" json:"-"`
	ImageVector       []byte         `dynamodbav:"image_vector,omitempty" json:"-"`
	ImageModelVersion string         `dynamodbav:"image_model_version,omitempty" json:"-"`
	Why               *Why           `dynamodbav:"why,omitempty" json:"why,omitempty"`
	TTL               int64          `dynamodbav:"ttl,omitempty" json:"-"`
	ArchiveSK         string         `dynamodbav:"archive_sk,omitempty" json:"-"`
	HeartedTS         string         `dynamodbav:"hearted_ts,omitempty" json:"hearted_ts,omitempty"`
	Read              bool           `dynamodbav:"-" json:"read"`
	Signal            int            `dynamodbav:"-" json:"signal"`
	Hearted           bool           `dynamodbav:"-" json:"hearted"`
	Archived          bool           `dynamodbav:"-" json:"archived,omitempty"`
	Similarity        *int           `dynamodbav:"-" json:"similarity,omitempty"`
	MatchSource       string         `dynamodbav:"-" json:"match_source,omitempty"`
	// Excerpt is set on a Search Match whose query words are in the summary
	// rather than the title: a window of the summary around the first such
	// word (#149). It is an API field only; Send never carries it.
	Excerpt string `dynamodbav:"-" json:"excerpt,omitempty"`
}

type Cluster struct {
	PK        string   `dynamodbav:"PK" json:"-"`
	SK        string   `dynamodbav:"SK" json:"-"`
	StoryID   string   `dynamodbav:"story_id" json:"story_id"`
	MemberIDs []string `dynamodbav:"member_ids,stringset" json:"member_ids"`
	CreatedAt string   `dynamodbav:"created_at" json:"created_at"`
	UpdatedAt string   `dynamodbav:"updated_at" json:"updated_at"`
	TTL       int64    `dynamodbav:"ttl" json:"-"`
	// MergedInto names the Cluster that absorbed this one, which then has no
	// Members and only points a worker holding its ID there (ADR 0010).
	MergedInto string `dynamodbav:"merged_into,omitempty" json:"-"`
}

// Older reports whether c survives a merge with other. Age never changes, so
// every worker merging the two picks the same one.
func (c Cluster) Older(other Cluster) bool {
	if c.CreatedAt != other.CreatedAt {
		return c.CreatedAt < other.CreatedAt
	}
	return c.StoryID < other.StoryID
}

// DeriveSearchText is the single writer-side definition used by live items,
// archive rows, replay, and schema backfills.
func DeriveSearchText(title, summary string) string {
	return strings.ToLower(strings.TrimSpace(title + " " + summary))
}

type Signal struct {
	PK                string `dynamodbav:"PK"`
	SK                string `dynamodbav:"SK"`
	ItemID            string `dynamodbav:"item_id"`
	Value             int    `dynamodbav:"value"`
	Vector            []byte `dynamodbav:"vector"`
	Title             string `dynamodbav:"title"`
	FeedID            string `dynamodbav:"feed_id"`
	CreatedAt         string `dynamodbav:"created_at"`
	Source            string `dynamodbav:"source,omitempty"`
	ModelVersion      string `dynamodbav:"model_version,omitempty"`
	ImageVector       []byte `dynamodbav:"image_vector,omitempty"`
	ImageModelVersion string `dynamodbav:"image_model_version,omitempty"`
}

type Behaviour struct {
	PK                string `dynamodbav:"PK"`
	SK                string `dynamodbav:"SK"`
	ItemID            string `dynamodbav:"item_id"`
	OpenedAt          string `dynamodbav:"opened_at"`
	Opened            bool   `dynamodbav:"opened,omitempty"`
	DwellMS           int64  `dynamodbav:"dwell_ms,omitempty"`
	ClickedThrough    bool   `dynamodbav:"clicked_through,omitempty"`
	Shared            bool   `dynamodbav:"shared,omitempty"`
	Vector            []byte `dynamodbav:"vector"`
	Title             string `dynamodbav:"title"`
	FeedID            string `dynamodbav:"feed_id"`
	ModelVersion      string `dynamodbav:"model_version,omitempty"`
	ImageVector       []byte `dynamodbav:"image_vector,omitempty"`
	ImageModelVersion string `dynamodbav:"image_model_version,omitempty"`
	TTL               int64  `dynamodbav:"ttl"`
}

type SizeCutoffs struct {
	P60 float64 `dynamodbav:"p60" json:"p60"`
	P90 float64 `dynamodbav:"p90" json:"p90"`
}

// Model is the persisted ranking snapshot. The sum and per-feed count fields
// are internal bookkeeping that makes explicit-signal updates exact without a
// partition-wide recompute; the normalized centroids and public counts are the
// observable model described by the product contract.
type Model struct {
	PK                    string                  `dynamodbav:"PK" json:"-"`
	SK                    string                  `dynamodbav:"SK" json:"-"`
	LikedCentroid         []byte                  `dynamodbav:"liked_centroid,omitempty" json:"-"`
	DislikedCentroid      []byte                  `dynamodbav:"disliked_centroid,omitempty" json:"-"`
	FeedPrior             map[string]float64      `dynamodbav:"feed_prior,omitempty" json:"-"`
	FeedSignalCount       map[string]int          `dynamodbav:"feed_signal_count,omitempty" json:"-"`
	ExplicitCount         int                     `dynamodbav:"explicit_count" json:"explicit_count"`
	LikedCount            int                     `dynamodbav:"liked_count" json:"liked_count"`
	DislikedCount         int                     `dynamodbav:"disliked_count" json:"disliked_count"`
	ImplicitCount         int                     `dynamodbav:"implicit_count" json:"implicit_count"`
	SizeCutoffs           *SizeCutoffs            `dynamodbav:"size_cutoffs,omitempty" json:"size_cutoffs,omitempty"`
	TagSizeCutoffs        map[string]*SizeCutoffs `dynamodbav:"tag_size_cutoffs,omitempty" json:"tag_size_cutoffs,omitempty"`
	ComputedAt            string                  `dynamodbav:"computed_at" json:"computed_at"`
	Version               string                  `dynamodbav:"version" json:"version"`
	ReplayTS              string                  `dynamodbav:"replay_ts,omitempty" json:"-"`
	ReplayVersion         string                  `dynamodbav:"replay_version,omitempty" json:"-"`
	LikedImageCentroid    []byte                  `dynamodbav:"liked_image_centroid,omitempty" json:"-"`
	DislikedImageCentroid []byte                  `dynamodbav:"disliked_image_centroid,omitempty" json:"-"`
	LikedImageCount       int                     `dynamodbav:"liked_image_count,omitempty" json:"liked_image_count,omitempty"`
	DislikedImageCount    int                     `dynamodbav:"disliked_image_count,omitempty" json:"disliked_image_count,omitempty"`
	ImageVersion          string                  `dynamodbav:"image_version,omitempty" json:"-"`

	LikedSum            []byte         `dynamodbav:"liked_sum,omitempty" json:"-"`
	DislikedSum         []byte         `dynamodbav:"disliked_sum,omitempty" json:"-"`
	LikedWeight         float64        `dynamodbav:"liked_weight,omitempty" json:"-"`
	DislikedWeight      float64        `dynamodbav:"disliked_weight,omitempty" json:"-"`
	FeedLikes           map[string]int `dynamodbav:"feed_likes,omitempty" json:"-"`
	FeedDislikes        map[string]int `dynamodbav:"feed_dislikes,omitempty" json:"-"`
	FeedImplicit        map[string]int `dynamodbav:"feed_implicit,omitempty" json:"-"`
	LikedImageSum       []byte         `dynamodbav:"liked_image_sum,omitempty" json:"-"`
	DislikedImageSum    []byte         `dynamodbav:"disliked_image_sum,omitempty" json:"-"`
	LikedImageWeight    float64        `dynamodbav:"liked_image_weight,omitempty" json:"-"`
	DislikedImageWeight float64        `dynamodbav:"disliked_image_weight,omitempty" json:"-"`
}

type Read struct {
	PK     string `dynamodbav:"PK"`
	SK     string `dynamodbav:"SK"`
	ReadAt string `dynamodbav:"read_at"`
	TTL    int64  `dynamodbav:"ttl"`
}

// ItemIdentity is the stable lookup for live and archived items. Archive
// identities never expire; LiveSK/LiveTTL preserve live-first resolution.
type ItemIdentity struct {
	PK      string `dynamodbav:"PK"`
	SK      string `dynamodbav:"SK"`
	ItemSK  string `dynamodbav:"item_sk,omitempty"`
	TTL     int64  `dynamodbav:"ttl,omitempty"`
	LiveSK  string `dynamodbav:"live_sk,omitempty"`
	LiveTTL int64  `dynamodbav:"live_ttl,omitempty"`
}

type ItemVector struct {
	PK                string `dynamodbav:"PK"`
	SK                string `dynamodbav:"SK"`
	Vector            []byte `dynamodbav:"vector"`
	ImageVector       []byte `dynamodbav:"image_vector,omitempty"`
	ImageModelVersion string `dynamodbav:"image_model_version,omitempty"`
	TTL               int64  `dynamodbav:"ttl"`
}

type Enclosure struct {
	URL    string `json:"url"`
	Type   string `json:"type,omitempty"`
	Length string `json:"length,omitempty"`
}

type Entry struct {
	LinkItem     bool
	GUID         string
	URL          string
	Title        string
	SummaryRaw   string
	ContentRaw   string
	Author       string
	Published    time.Time
	DisplayDate  string
	Enclosures   []Enclosure
	PageHTMLHint string
	VideoID      string
	IsShort      bool
}

type FetchResult struct {
	NotModified bool
	Title       string
	SiteURL     string
	ETag        string
	Modified    string
	Entries     []Entry
}

type FeedMessage struct {
	User   string `json:"user"`
	FeedID string `json:"feed_id"`
}

type ItemMessage struct {
	LinkItem      bool        `json:"link_item,omitempty"`
	User          string      `json:"user"`
	FeedID        string      `json:"feed_id"`
	ItemID        string      `json:"item_id"`
	URL           string      `json:"url"`
	ExternalURL   string      `json:"external_url,omitempty"`
	PostType      string      `json:"post_type,omitempty"`
	Title         string      `json:"title"`
	SummaryRaw    string      `json:"summary_raw,omitempty"`
	ContentRaw    string      `json:"content_raw,omitempty"`
	Author        string      `json:"author,omitempty"`
	PublishedTS   string      `json:"published_ts"`
	DisplayDate   string      `json:"display_date,omitempty"`
	EnclosureURLs []Enclosure `json:"enclosure_urls,omitempty"`
	MediaType     string      `json:"media_type,omitempty"`
	VideoID       string      `json:"video_id,omitempty"`
	IsShort       bool        `json:"is_short,omitempty"`
	Reprocess     bool        `json:"reprocess,omitempty"`
	ForceExtract  bool        `json:"force_extract,omitempty"`
	ForceSummary  bool        `json:"force_summary,omitempty"`
}

type FeedCandidate struct {
	FeedURL      string `json:"feed_url"`
	Title        string `json:"title"`
	Type         string `json:"type"`
	Connector    string `json:"connector"`
	SiteURL      string `json:"site_url,omitempty"`
	BadgeURL     string `json:"badge_url,omitempty"`
	AvatarURL    string `json:"avatar_url,omitempty"`
	Cadence      string `json:"cadence,omitempty"`
	ItemCount    int    `json:"item_count"`
	NewestItemTS string `json:"newest_item_ts,omitempty"`
}

func UserPK(user string) string    { return "U#" + user }
func FeedSK(id string) string      { return "F#" + id }
func SignalSK(id string) string    { return "S#" + id }
func BehaviourSK(id string) string { return "B#" + id }
func ReadSK(id string) string      { return "R#" + id }

// ItemIdentitySK keys an Item's identity row, which points at the row holding
// the Item. Its expiry means the Item is live; with no expiry it points a Kept
// Item at its Archive row. Remembering that an Item was ever ingested is the
// known marker's job, not this row's (ADR 0008).
func ItemIdentitySK(id string) string { return "D#" + id }

// ItemKnownSK keys the marker that remembers an Item forever, so a Republish
// stays ignored after the Item Expires (ADR 0008).
func ItemKnownSK(id string) string { return "KNOWN#" + id }

// ItemLinkKnownSK keys the marker that remembers a link a Feed has served
// forever, so an article sent again under a new entry ID is ignored too (ADR
// 0008). The link is the one the Feed gave, fragment included: page#v1 and
// page#v2 are two entries. It is hashed because a link can outgrow a sort key.
func ItemLinkKnownSK(feedID, link string) string {
	return "KNOWNLINK#" + hashID(feedID+"\x00"+link)
}
func ItemVectorSK(id string) string { return "V#" + id }
func ClusterSK(id string) string    { return "T#" + id }

func ArchiveSK(hearted time.Time, id string) string {
	return "A#" + Timestamp(hearted) + "#" + id
}

func ItemSK(published time.Time, id string) string {
	return "I#" + Timestamp(published) + "#" + id
}

// Timestamp has a fixed-width fractional component so lexical DynamoDB order
// is identical to chronological order.
func Timestamp(value time.Time) string { return value.UTC().Format(TimeLayout) }

const (
	DestinationSK = "DESTINATION"
	// SendQuotaSK holds the hourly Send count apart from the Destination.
	SendQuotaSK = "SEND_QUOTA"
	// ReadVersionSK counts a user's Read changes, so a cached copy of their
	// Read markers can tell it is stale without reloading them.
	ReadVersionSK = "READ_VERSION"
	// FeedVersionSK counts a user's API Feed changes, so a cached copy of
	// their Feeds can tell it is stale without reloading them.
	FeedVersionSK = "FEED_VERSION"
	// FeedbackVersionSK counts a user's Boost, Bury, Keep and Unkeep changes,
	// so a cached copy of Items that shows them can tell it is stale.
	FeedbackVersionSK = "FEEDBACK_VERSION"
	// JudgeModeSK holds whether the Judge is on for a user (ADR 0011).
	JudgeModeSK = "JUDGE_MODE"
)

// Destination is where a user Sends Items. It lives in its own row so the
// secret is only read on the Send, ping, and settings paths.
type Destination struct {
	PK             string `dynamodbav:"PK" json:"-"`
	SK             string `dynamodbav:"SK" json:"-"`
	URL            string `dynamodbav:"url" json:"url"`
	Secret         string `dynamodbav:"secret" json:"-"`
	Label          string `dynamodbav:"label" json:"label"`
	Enabled        bool   `dynamodbav:"enabled" json:"enabled"`
	ReceiverUserID string `dynamodbav:"receiver_user_id" json:"-"`
	LastDeliveryAt string `dynamodbav:"last_delivery_at,omitempty" json:"last_delivery_at,omitempty"`
	LastStatus     string `dynamodbav:"last_status,omitempty" json:"last_status,omitempty"`
}
