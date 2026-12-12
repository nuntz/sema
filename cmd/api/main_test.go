package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"mime/multipart"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-lambda-go/events"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	"github.com/nuntz/sema/internal/auth"
	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/feedstatus"
	"github.com/nuntz/sema/internal/store"
	"github.com/nuntz/sema/internal/vectorstore"
)

func TestSimilarMatchesExcludeSelfWeakAndRespectLimit(t *testing.T) {
	got := similarMatches([]vectorstore.Match{
		{Key: "self", Similarity: 100},
		{Key: "weak", Similarity: 39},
		{Key: "one", Similarity: 91},
		{Key: "two", Similarity: 78},
	}, map[string]bool{"self": true}, 1)
	if len(got) != 1 || got[0].Key != "one" {
		t.Fatalf("similar matches = %#v", got)
	}
}

func TestFuseMatches(t *testing.T) {
	tests := []struct {
		name  string
		text  []vectorstore.Match
		image []vectorstore.Match
		floor int
		limit int
		want  []fusedMatch
	}{
		{name: "image only", image: []vectorstore.Match{{Key: "photo", Similarity: 82}}, floor: DefaultImageSearchFloor, limit: 10, want: []fusedMatch{{Key: "photo", Similarity: 82, MatchSource: "image"}}},
		{name: "text only", text: []vectorstore.Match{{Key: "article", Similarity: 76}}, floor: DefaultImageSearchFloor, limit: 10, want: []fusedMatch{{Key: "article", Similarity: 76, MatchSource: "text"}}},
		{
			name:  "both boosted above singletons",
			text:  []vectorstore.Match{{Key: "text", Similarity: 90}, {Key: "both", Similarity: 70}},
			image: []vectorstore.Match{{Key: "image", Similarity: 88}, {Key: "both", Similarity: 85}},
			floor: DefaultImageSearchFloor, limit: 10,
			want: []fusedMatch{{Key: "both", Similarity: 85, MatchSource: "both"}, {Key: "image", Similarity: 88, MatchSource: "image"}, {Key: "text", Similarity: 90, MatchSource: "text"}},
		},
		{name: "default image floor", image: []vectorstore.Match{{Key: "dropped", Similarity: 24}, {Key: "kept", Similarity: 25}}, floor: DefaultImageSearchFloor, limit: 10, want: []fusedMatch{{Key: "kept", Similarity: 25, MatchSource: "image"}}},
		{name: "limit", text: []vectorstore.Match{{Key: "one", Similarity: 90}, {Key: "two", Similarity: 80}}, floor: DefaultImageSearchFloor, limit: 1, want: []fusedMatch{{Key: "one", Similarity: 90, MatchSource: "text"}}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := fuseMatches(test.text, test.image, test.floor, test.limit)
			if len(got) != len(test.want) {
				t.Fatalf("fused = %#v, want %#v", got, test.want)
			}
			for index := range test.want {
				if got[index].Key != test.want[index].Key || got[index].Similarity != test.want[index].Similarity || got[index].MatchSource != test.want[index].MatchSource {
					t.Fatalf("fused[%d] = %#v, want %#v", index, got[index], test.want[index])
				}
			}
		})
	}
}

func TestResponseEncodesNilCollectionsAsArrays(t *testing.T) {
	got := response(http.StatusOK, struct {
		Items      []string       `json:"items"`
		Nested     map[string]any `json:"nested"`
		NextCursor *string        `json:"next_cursor"`
		Opaque     []byte         `json:"opaque"`
	}{Nested: map[string]any{"items": []int(nil)}})
	want := `{"items":[],"nested":{"items":[]},"next_cursor":null,"opaque":null}`
	if got.Body != want {
		t.Fatalf("response body = %s, want %s", got.Body, want)
	}
}

func TestGetSearchEncodesEmptyGroupsAsArrays(t *testing.T) {
	server := &server{store: &fakeAPIStore{}, snapshotStore: &fakeSnapshotStore{}}
	got := server.getSearch(context.Background(), server.requestSnapshot("user"), map[string]string{"q": "pulumi"})
	if got.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
	}
	var body struct {
		Matches struct {
			Window  json.RawMessage `json:"window"`
			Archive json.RawMessage `json:"archive"`
		} `json:"matches"`
		Related struct {
			Window  json.RawMessage `json:"window"`
			Archive json.RawMessage `json:"archive"`
		} `json:"related"`
	}
	if err := json.Unmarshal([]byte(got.Body), &body); err != nil {
		t.Fatal(err)
	}
	for name, encoded := range map[string]json.RawMessage{
		"matches.window": body.Matches.Window, "matches.archive": body.Matches.Archive,
		"related.window": body.Related.Window, "related.archive": body.Related.Archive,
	} {
		if string(encoded) != "[]" {
			t.Errorf("%s = %s, want []", name, encoded)
		}
	}
}

func TestGetItemsReturnsUnreadPageWithReadAnchor(t *testing.T) {
	server := &server{store: &fakeAPIStore{itemsForFeeds: func(_ context.Context, _ string, _ domain.Order, _ string, limit int, includeRead, fill bool, allowed, excluded map[string]bool, window domain.FetchWindow, snapshot map[string]bool) ([]domain.Item, string, *domain.Item, error) {
		if limit != 2 || includeRead {
			t.Fatal("wrong unread page request")
		}
		return []domain.Item{{ItemID: "new"}, {ItemID: "old"}}, "", &domain.Item{ItemID: "anchor", PublishedTS: "2026-09-17T00:00:00Z"}, nil
	}}, snapshotStore: withFeeds([]domain.Feed{{FeedID: "feed"}})}
	got := server.getItems(context.Background(), server.requestSnapshot("user"), map[string]string{
		"order": "chrono", "limit": "2",
	})
	if got.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
	}
	var body struct {
		Items      []domain.Item `json:"items"`
		ReadAnchor struct {
			ItemID      string `json:"item_id"`
			PublishedTS string `json:"published_ts"`
		} `json:"read_anchor"`
	}
	if err := json.Unmarshal([]byte(got.Body), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Items) != 2 || body.Items[0].ItemID != "new" || body.Items[1].ItemID != "old" {
		t.Fatalf("items = %#v", body.Items)
	}
	if body.ReadAnchor.ItemID != "anchor" || body.ReadAnchor.PublishedTS == "" {
		t.Fatalf("read anchor = %#v", body.ReadAnchor)
	}
}

// A Link Item has no body and that is not a failure (GLOSSARY), so its JSON
// says so with link_item; an ordinary Item's JSON leaves the key out.
func TestItemResponsesFlagOnlyLinkItems(t *testing.T) {
	link := domain.Item{ItemID: "link", FeedID: "feed", LinkItem: true}
	ordinary := domain.Item{ItemID: "ordinary", FeedID: "feed"}
	server := &server{store: &fakeAPIStore{
		itemsForFeeds: func(context.Context, string, domain.Order, string, int, bool, bool, map[string]bool, map[string]bool, domain.FetchWindow, map[string]bool) ([]domain.Item, string, *domain.Item, error) {
			return []domain.Item{link, ordinary}, "", nil, nil
		},
		archiveItem: func(_ context.Context, _, itemID string) (domain.Item, error) {
			if itemID == "link" {
				return link, nil
			}
			return ordinary, nil
		},
	}, snapshotStore: withFeeds([]domain.Feed{{FeedID: "feed"}})}

	got := server.getItems(context.Background(), server.requestSnapshot("user"), map[string]string{})
	var page struct {
		Items []map[string]json.RawMessage `json:"items"`
	}
	if err := json.Unmarshal([]byte(got.Body), &page); err != nil || len(page.Items) != 2 {
		t.Fatalf("items = %d, %s (%v)", got.StatusCode, got.Body, err)
	}
	if flag := string(page.Items[0]["link_item"]); flag != "true" {
		t.Errorf("Link Item's link_item = %q, want true", flag)
	}
	if flag, present := page.Items[1]["link_item"]; present {
		t.Errorf("ordinary Item carries link_item = %s", flag)
	}

	for itemID, want := range map[string]bool{"link": true, "ordinary": false} {
		got := server.getArchiveItem(context.Background(), "user", itemID)
		if got.StatusCode != http.StatusOK {
			t.Fatalf("archive item %s = %d, %s", itemID, got.StatusCode, got.Body)
		}
		if present := strings.Contains(got.Body, `"link_item":true`); present != want || (!want && strings.Contains(got.Body, `"link_item"`)) {
			t.Errorf("archive item %s body = %s, want link_item %v", itemID, got.Body, want)
		}
	}
}

func TestGetItemsReportsHasReadWithoutAnchor(t *testing.T) {
	for _, test := range []struct {
		name    string
		markers map[string]bool
		want    bool
	}{
		{"read markers", map[string]bool{"elsewhere": true}, true},
		{"no read markers", map[string]bool{}, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			state := withFeeds([]domain.Feed{{FeedID: "feed"}})
			state.markers = test.markers
			server := &server{store: &fakeAPIStore{
				itemsForFeeds: func(context.Context, string, domain.Order, string, int, bool, bool, map[string]bool, map[string]bool, domain.FetchWindow, map[string]bool) ([]domain.Item, string, *domain.Item, error) {
					return []domain.Item{}, "", nil, nil
				},
			}, snapshotStore: state}
			ctx, fields := withRequestFields(context.Background())
			got := server.getItems(ctx, server.requestSnapshot("user"), map[string]string{"order": "interest"})
			var body struct {
				HasRead *bool `json:"has_read"`
			}
			if err := json.Unmarshal([]byte(got.Body), &body); err != nil || got.StatusCode != http.StatusOK {
				t.Fatalf("status = %d, body = %s, err = %v", got.StatusCode, got.Body, err)
			}
			if body.HasRead == nil || *body.HasRead != test.want {
				t.Fatalf("has_read = %v, body = %s", body.HasRead, got.Body)
			}
			if fields["QueryCalls"] != "0" || fields["ScannedCount"] != "0" {
				t.Fatalf("fields = %v", fields)
			}
		})
	}
}

func TestGetItemsFiltersByFeed(t *testing.T) {
	for _, test := range []struct {
		name    string
		feedID  string
		wantIDs []string
	}{
		{name: "one feed", feedID: "alpha", wantIDs: []string{"alpha-item"}},
		{name: "muted feed", feedID: "muted", wantIDs: []string{}},
		{name: "unknown feed", feedID: "unknown", wantIDs: []string{}},
	} {
		t.Run(test.name, func(t *testing.T) {
			db := &fakeAPIStore{itemsForFeeds: func(_ context.Context, _ string, _ domain.Order, _ string, _ int, _, _ bool, allowed, _ map[string]bool, _ domain.FetchWindow, _ map[string]bool) ([]domain.Item, string, *domain.Item, error) {
				if test.feedID == "alpha" {
					if len(allowed) != 1 || !allowed["alpha"] {
						t.Fatalf("allowed=%v", allowed)
					}
					return []domain.Item{{ItemID: "alpha-item"}}, "", nil, nil
				}
				if len(allowed) != 0 {
					t.Fatalf("allowed=%v", allowed)
				}
				return nil, "", nil, nil
			}}
			server := &server{
				store: db, snapshotStore: withFeeds([]domain.Feed{
					{FeedID: "alpha"}, {FeedID: "beta"}, {FeedID: "muted", Muted: true},
				}),
			}
			got := server.getItems(context.Background(), server.requestSnapshot("user"), map[string]string{
				"order": "chrono", "feed": test.feedID,
			})
			if got.StatusCode != http.StatusOK {
				t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
			}
			var body struct {
				Items []domain.Item `json:"items"`
			}
			if err := json.Unmarshal([]byte(got.Body), &body); err != nil {
				t.Fatal(err)
			}
			gotIDs := make([]string, len(body.Items))
			for index, item := range body.Items {
				gotIDs[index] = item.ItemID
			}
			if strings.Join(gotIDs, ",") != strings.Join(test.wantIDs, ",") {
				t.Fatalf("item IDs = %#v, want %#v", gotIDs, test.wantIDs)
			}
		})
	}
}

func TestGetItemsAppliesTagCutoffsOnlyToTagScope(t *testing.T) {
	modelLoads := 0
	db := &fakeAPIStore{
		model: func(context.Context, string) (domain.Model, error) {
			modelLoads++
			return domain.Model{ExplicitCount: 10, SizeCutoffs: &domain.SizeCutoffs{P60: 0.1, P90: 0.2}, TagSizeCutoffs: map[string]*domain.SizeCutoffs{"tech": {P60: 0.4, P90: 0.5}}}, nil
		},
		itemsForFeeds: func(_ context.Context, _ string, _ domain.Order, _ string, _ int, _, _ bool, allowed, _ map[string]bool, _ domain.FetchWindow, _ map[string]bool) ([]domain.Item, string, *domain.Item, error) {
			rows := []domain.Item{}
			for _, item := range []domain.Item{{ItemID: "tagged", FeedID: "tagged-feed", Score: 0.45, Size: "S"}, {ItemID: "plain", FeedID: "plain-feed", Score: 0.45, Size: "S"}} {
				if allowed == nil || allowed[item.FeedID] {
					rows = append(rows, item)
				}
			}
			return rows, "", nil, nil
		}}
	server := &server{
		store: db, snapshotStore: withFeeds([]domain.Feed{
			{FeedID: "tagged-feed", Tags: []string{"tech"}},
			{FeedID: "plain-feed"},
		}),
	}
	get := func(query map[string]string) []domain.Item {
		t.Helper()
		got := server.getItems(context.Background(), server.requestSnapshot("user"), query)
		if got.StatusCode != http.StatusOK {
			t.Fatalf("query %#v returned %d: %s", query, got.StatusCode, got.Body)
		}
		var body struct {
			Items []domain.Item `json:"items"`
		}
		if err := json.Unmarshal([]byte(got.Body), &body); err != nil {
			t.Fatal(err)
		}
		return body.Items
	}

	tagged := get(map[string]string{"tag": " TeCh "})
	if len(tagged) != 1 || tagged[0].ItemID != "tagged" || tagged[0].Size != "M" {
		t.Fatalf("tagged items = %#v", tagged)
	}
	for name, query := range map[string]map[string]string{
		"all":      {},
		"untagged": {"tag": "__untagged"},
		"feed":     {"feed": "tagged-feed"},
	} {
		items := get(query)
		if len(items) == 0 {
			t.Fatalf("%s items = %#v", name, items)
		}
		for _, item := range items {
			if item.Size != "S" {
				t.Errorf("%s item %s size = %s, want stored S", name, item.ItemID, item.Size)
			}
		}
	}
	if modelLoads != 1 {
		t.Fatalf("model loads = %d, want one tagged-request load", modelLoads)
	}
}

func TestGridEndpointsRejectCombinedTagAndFeed(t *testing.T) {
	server := &server{}
	query := map[string]string{"tag": "tech", "feed": "alpha"}
	for _, test := range []struct {
		name string
		get  func() events.APIGatewayV2HTTPResponse
	}{
		{name: "items", get: func() events.APIGatewayV2HTTPResponse {
			return server.getItems(context.Background(), server.requestSnapshot("user"), query)
		}},
		{name: "stories", get: func() events.APIGatewayV2HTTPResponse {
			return server.getStories(context.Background(), server.requestSnapshot("user"), query)
		}},
		{name: "archive", get: func() events.APIGatewayV2HTTPResponse {
			return server.getArchive(context.Background(), server.requestSnapshot("user"), query)
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := test.get()
			if got.StatusCode != http.StatusBadRequest || !strings.Contains(got.Body, "tag and feed cannot be combined") {
				t.Fatalf("response = %d, %s", got.StatusCode, got.Body)
			}
		})
	}
}

func TestGetStoriesReturnsArray(t *testing.T) {
	server := &server{
		store: &fakeAPIStore{}, snapshotStore: withFeeds([]domain.Feed{{FeedID: "feed"}}),
	}
	got := server.getStories(context.Background(), server.requestSnapshot("user"), map[string]string{})
	if got.StatusCode != http.StatusOK || got.Body != `{"stories":[]}` {
		t.Fatalf("stories response = %d, %s", got.StatusCode, got.Body)
	}
}

func TestGetStoriesIncludesOrderingAndSize(t *testing.T) {
	now := time.Now().UTC()
	pk := domain.UserPK("user")
	items := []domain.Item{
		{PK: pk, SK: domain.ItemSK(now, "lead"), ItemID: "lead", FeedID: "one", URL: "https://example.com/lead", Title: "Lead", PublishedTS: domain.Timestamp(now), FetchedTS: domain.Timestamp(now), Score: 1, Size: "L", TTL: now.Add(time.Hour).Unix()},
		{PK: pk, SK: domain.ItemSK(now.Add(-time.Minute), "member"), ItemID: "member", FeedID: "two", URL: "https://example.com/member", Title: "Member", PublishedTS: domain.Timestamp(now.Add(-time.Minute)), FetchedTS: domain.Timestamp(now), Score: 0.8, Size: "M", TTL: now.Add(time.Hour).Unix()},
	}
	storyRow := domain.Cluster{PK: pk, SK: domain.ClusterSK("story"), StoryID: "story", MemberIDs: []string{"lead", "member"}, CreatedAt: domain.Timestamp(now), UpdatedAt: domain.Timestamp(now), TTL: now.Add(time.Hour).Unix()}
	model := domain.Model{PK: pk, SK: "MODEL", ExplicitCount: 10, SizeCutoffs: &domain.SizeCutoffs{P60: 1.2, P90: 1.3}}
	db := &fakeAPIStore{
		clusters: func(context.Context, string) ([]domain.Cluster, error) { return []domain.Cluster{storyRow}, nil },
		resolveConsistent: func(context.Context, string, []string, map[string]bool) ([]domain.Item, error) {
			return append([]domain.Item(nil), items...), nil
		},
		model: func(context.Context, string) (domain.Model, error) { return model, nil },
	}
	clock := now
	server := &server{
		store: db, snapshotStore: withFeeds([]domain.Feed{
			{FeedID: "one"}, {FeedID: "two"},
		}),
		now: func() time.Time { return clock },
	}
	got := server.getStories(context.Background(), server.requestSnapshot("user"), map[string]string{})
	if got.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
	}
	var body struct {
		Stories []struct {
			OrderKey float64 `json:"order_key"`
			Size     string  `json:"size"`
		} `json:"stories"`
	}
	if err := json.Unmarshal([]byte(got.Body), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Stories) != 1 || math.Abs(body.Stories[0].OrderKey-1.1) > 1e-9 || body.Stories[0].Size != "M" {
		t.Fatalf("stories = %#v", body.Stories)
	}
	// Date scoping happens before story rendering. Once only one source remains,
	// that item must be available as an individual item rather than hidden.
	windowQuery := map[string]string{
		"include_read":   "true",
		"fetched_from":   domain.Timestamp(now.Add(-time.Hour)),
		"fetched_before": domain.Timestamp(now.Add(time.Hour)),
	}
	got = server.getStories(context.Background(), server.requestSnapshot("user"), windowQuery)
	if got.StatusCode != http.StatusOK || !strings.Contains(got.Body, `"story_id":"story"`) {
		t.Fatalf("in-window story = %d, %s", got.StatusCode, got.Body)
	}
	// The Item's fetch time moves no version, so its cached Story shows it
	// only once the Story TTL has passed.
	items[1].FetchedTS = domain.Timestamp(now.Add(-24 * time.Hour))
	clock = clock.Add(4 * time.Minute)
	got = server.getStories(context.Background(), server.requestSnapshot("user"), windowQuery)
	if got.StatusCode != http.StatusOK || got.Body != `{"stories":[]}` {
		t.Fatalf("single-source story = %d, %s", got.StatusCode, got.Body)
	}
	db.itemsForFeeds = func(_ context.Context, _ string, _ domain.Order, _ string, _ int, _, _ bool, _, _ map[string]bool, window domain.FetchWindow, _ map[string]bool) ([]domain.Item, string, *domain.Item, error) {
		if !window.Contains(items[0].FetchedTS) || window.Contains(items[1].FetchedTS) {
			t.Fatal("incorrect window")
		}
		return items[:1], "", nil, nil
	}
	got = server.getItems(context.Background(), server.requestSnapshot("user"), windowQuery)
	var itemBody struct {
		Items []domain.Item `json:"items"`
	}
	if err := json.Unmarshal([]byte(got.Body), &itemBody); err != nil {
		t.Fatal(err)
	}
	if got.StatusCode != http.StatusOK || len(itemBody.Items) != 1 || itemBody.Items[0].ItemID != "lead" {
		t.Fatalf("date-scoped items = %d, %s", got.StatusCode, got.Body)
	}

}

type apiQueue struct {
	input *sqs.SendMessageBatchInput
	send  func(*sqs.SendMessageBatchInput) (*sqs.SendMessageBatchOutput, error)
}

func (q *apiQueue) SendMessageBatch(_ context.Context, input *sqs.SendMessageBatchInput, _ ...func(*sqs.Options)) (*sqs.SendMessageBatchOutput, error) {
	if q.send != nil {
		return q.send(input)
	}
	q.input = input
	return &sqs.SendMessageBatchOutput{}, nil
}

func TestSessionRoutesCreateAndDeleteFirstPartySession(t *testing.T) {
	updateCount := 0
	sessions := &fakeSessions{}
	repository := &fakeAPIStore{user: func(context.Context, string) (domain.User, error) {
		return domain.User{Email: "reader@example.com", OrderPref: domain.OrderInterest}, nil
	}, ensureUser: func(context.Context, string, string) error { updateCount++; return nil }}
	server := &server{
		store: repository, snapshotStore: &fakeSnapshotStore{}, sessions: auth.NewSessions(sessions),
		verifyGoogle: func(_ context.Context, credential string) (auth.Claims, error) {
			if credential != "google-token" {
				t.Fatalf("credential = %q", credential)
			}
			return auth.Claims{Subject: "reader", Email: "reader@example.com"}, nil
		},
	}
	created, err := server.handle(context.Background(), apiRequest(http.MethodPost, "/api/session", `{"credential":"google-token"}`))
	if err != nil || created.StatusCode != http.StatusOK {
		t.Fatalf("create session = %d, %s, %v", created.StatusCode, created.Body, err)
	}
	if len(created.Cookies) != 1 || !strings.HasPrefix(created.Cookies[0], auth.SessionCookieName+"=") {
		t.Fatalf("create cookies = %#v", created.Cookies)
	}
	setCookie, err := http.ParseSetCookie(created.Cookies[0])
	if err != nil {
		t.Fatal(err)
	}
	if setCookie.Path != "/api" || setCookie.MaxAge != int(auth.SessionLifetime.Seconds()) || !setCookie.Secure || !setCookie.HttpOnly || setCookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("session cookie = %#v", setCookie)
	}
	if sessions.hash == setCookie.Value {
		t.Fatal("session record used the raw credential as its key")
	}

	authenticated := apiRequest(http.MethodGet, "/api/not-found", "")
	authenticated.Cookies = []string{auth.SessionCookieName + "=" + setCookie.Value}
	notFound, err := server.handle(context.Background(), authenticated)
	if err != nil || notFound.StatusCode != http.StatusNotFound {
		t.Fatalf("authenticated response = %d, %s, %v", notFound.StatusCode, notFound.Body, err)
	}
	if updateCount != 1 {
		t.Fatalf("profile updates = %d, want login upsert only", updateCount)
	}

	items := apiRequest(http.MethodGet, "/api/items//", "")
	items.Cookies = []string{auth.SessionCookieName + "=" + setCookie.Value}
	itemsResponse, err := server.handle(context.Background(), items)
	if err != nil || itemsResponse.StatusCode != http.StatusOK {
		t.Fatalf("normalized items response = %d, %s, %v", itemsResponse.StatusCode, itemsResponse.Body, err)
	}

	request := apiRequest(http.MethodDelete, "/api/session", "")
	request.Cookies = []string{auth.SessionCookieName + "=" + setCookie.Value}
	cleared, err := server.handle(context.Background(), request)
	if err != nil || cleared.StatusCode != http.StatusNoContent {
		t.Fatalf("delete session = %d, %s, %v", cleared.StatusCode, cleared.Body, err)
	}
	if len(cleared.Cookies) != 13 || !strings.Contains(cleared.Cookies[0], "Max-Age=0") {
		t.Fatalf("clear cookies = %#v", cleared.Cookies)
	}
	if sessions.deleted != sessions.hash {
		t.Fatalf("deleted hash = %s, session = %s", sessions.deleted, sessions.hash)
	}
}

func TestHandleRejectsCrossSiteMutationsBeforeAuthentication(t *testing.T) {
	request := apiRequest(http.MethodPost, "/api/session", `{"credential":"ignored"}`)
	request.Headers = map[string]string{"Sec-Fetch-Site": "cross-site"}
	got, err := (&server{}).handle(context.Background(), request)
	if err != nil || got.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-site response = %d, %s, %v", got.StatusCode, got.Body, err)
	}
	for _, site := range []string{"", "same-origin", "none"} {
		if crossSiteMutation(http.MethodPost, map[string]string{"sec-fetch-site": site}) {
			t.Errorf("site %q was rejected", site)
		}
	}
	if crossSiteMutation(http.MethodGet, map[string]string{"sec-fetch-site": "cross-site"}) {
		t.Fatal("cross-site GET was rejected")
	}
}

func TestAPIRouteTemplateBoundsDynamicPaths(t *testing.T) {
	tests := []struct {
		method, path, want string
	}{
		{http.MethodGet, "/items/first", "GET /items/{item_id}"},
		{http.MethodGet, "/stories", "GET /stories"},
		{http.MethodGet, "/items/second/similar", "GET /items/{item_id}/similar"},
		{http.MethodPost, "/items/secret/behaviour", "POST /items/{item_id}/behaviour"},
		{http.MethodPost, "/items/secret/events", "POST /items/{item_id}/events"},
		{http.MethodGet, "/feeds/counts", "GET /feeds/counts"},
		{http.MethodPatch, "/feeds/private-feed", "PATCH /feeds/{feed_id}"},
		{http.MethodPost, "/feeds/private-feed/retry", "POST /feeds/{feed_id}/retry"},
		{"CUSTOM-secret", "/unknown/private", "$unmatched"},
	}
	for _, test := range tests {
		if got := apiRouteTemplate(test.method, test.path); got != test.want {
			t.Errorf("apiRouteTemplate(%q, %q) = %q, want %q", test.method, test.path, got, test.want)
		}
	}
}

func TestAPIEmitsOneRequestEventIncludingServerErrors(t *testing.T) {
	db := &fakeAPIStore{ensureUser: func(context.Context, string, string) error { return errors.New("store unavailable") }}
	type metricEvent struct {
		metrics    map[string]float64
		dimensions map[string]string
	}
	events := []metricEvent{}
	server := &server{
		store: db,
		verifyGoogle: func(context.Context, string) (auth.Claims, error) {
			return auth.Claims{Subject: "reader", Email: "reader@example.com"}, nil
		},
		emit: func(metrics map[string]float64, dimensions map[string]string) {
			events = append(events, metricEvent{metrics: metrics, dimensions: dimensions})
		},
	}
	got, err := server.handle(context.Background(), apiRequest(http.MethodPost, "/api/session", `{"credential":"token"}`))
	if err != nil || got.StatusCode != http.StatusInternalServerError {
		t.Fatalf("handle = %#v, %v", got, err)
	}
	if len(events) != 1 {
		t.Fatalf("metric events = %#v", events)
	}
	event := events[0]
	if event.metrics["APIRequests"] != 1 || event.metrics["APIRequestDurationMs"] < 0 || event.metrics["APIServerErrors"] != 1 {
		t.Fatalf("metrics = %#v", event.metrics)
	}
	if len(event.dimensions) != 4 || event.dimensions["Route"] != "POST /session" || event.dimensions["Status"] != "500" ||
		event.dimensions["ReadUnits"] != "0" || event.dimensions["WriteUnits"] != "0" {
		t.Fatalf("dimensions = %#v", event.dimensions)
	}
}

func apiRequest(method, path, body string) events.APIGatewayV2HTTPRequest {
	return events.APIGatewayV2HTTPRequest{
		RawPath: path, Body: body,
		RequestContext: events.APIGatewayV2HTTPRequestContext{HTTP: events.APIGatewayV2HTTPRequestContextHTTPDescription{Method: method}},
	}
}

func TestParseIncludeRead(t *testing.T) {
	for _, test := range []struct {
		name  string
		value string
		want  bool
		err   bool
	}{
		{name: "default", value: "", want: false},
		{name: "unread only", value: "false", want: false},
		{name: "all items", value: "true", want: true},
		{name: "invalid", value: "yes", err: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			got, err := parseIncludeRead(test.value)
			if (err != nil) != test.err || got != test.want {
				t.Fatalf("parseIncludeRead(%q) = %v, %v", test.value, got, err)
			}
		})
	}
}

func TestNormalizeTagsAndFeedStatus(t *testing.T) {
	tags, err := normalizeTags([]string{" Dev ", "dev", "ニュース"})
	if err != nil || len(tags) != 2 || tags[0] != "dev" || tags[1] != "ニュース" {
		t.Fatalf("tags = %#v, err = %v", tags, err)
	}
	if got := feedstatus.Status(domain.Feed{ErrorCount: 3}); got != "broken" {
		t.Fatalf("broken status = %q", got)
	}
	if got := feedstatus.Status(domain.Feed{Muted: true, ErrorCount: 3}); got != "muted" {
		t.Fatalf("muted status = %q", got)
	}
}

func TestAddRedditFeedIsRefused(t *testing.T) {
	bodies := []string{
		`{"feed_url":"https://old.reddit.com/r/Castles/new.rss","connector":"reddit","title":"untrusted listing title","site_url":"https://example.com/"}`,
		`{"feed_url":"https://example.com/feed.xml","connector":"reddit"}`,
	}
	for _, input := range redditInputs {
		body, _ := json.Marshal(map[string]string{"feed_url": input})
		bodies = append(bodies, string(body))
	}
	for _, body := range bodies {
		t.Run(body, func(t *testing.T) {
			saved := false
			state := &fakeSnapshotStore{putFeed: func(context.Context, domain.Feed) error { saved = true; return nil }}
			queue := &apiQueue{}
			server := &server{store: &fakeAPIStore{}, snapshotStore: state, queue: queue}
			got := server.addFeed(context.Background(), server.requestSnapshot("user"), body)
			assertRedditEnded(t, got.StatusCode, got.Body)
			if saved || queue.input != nil {
				t.Fatalf("saved = %v, queue input = %#v", saved, queue.input)
			}
		})
	}
}

// Re-adding a subreddit that is still followed is refused like any other
// Reddit address, and leaves the existing Feed row alone.
func TestAddRedditFeedAlreadyFollowedIsRefused(t *testing.T) {
	saved := false
	listed := domain.Feed{FeedID: "legacy", Connector: domain.ConnectorReddit, URL: "https://www.reddit.com/r/castles/.rss"}
	db := &fakeAPIStore{feed: func(_ context.Context, _, feedID string) (domain.Feed, error) {
		if feedID != "legacy" {
			return domain.Feed{}, store.ErrNotFound
		}
		return listed, nil
	}}
	state := withFeeds([]domain.Feed{listed})
	state.putFeed = func(context.Context, domain.Feed) error { saved = true; return nil }
	server := &server{store: db, snapshotStore: state, queue: &apiQueue{}}
	got := server.addFeed(context.Background(), server.requestSnapshot("user"), `{"feed_url":"https://www.reddit.com/r/castles/new.rss","connector":"reddit"}`)
	assertRedditEnded(t, got.StatusCode, got.Body)
	if saved {
		t.Fatal("refused add saved a Feed")
	}
}

// No Feed can change its URL: only Reddit Feeds could, and Reddit ended its
// public feeds (ADR 0009).
func TestPatchFeedURLIsRefused(t *testing.T) {
	for _, feed := range []domain.Feed{
		{FeedID: "rss", Connector: domain.ConnectorRSS, URL: "https://example.com/feed.xml"},
		{FeedID: "youtube", Connector: domain.ConnectorYouTube, URL: "https://www.youtube.com/feeds/videos.xml?channel_id=UC123"},
		{FeedID: "reddit", Connector: domain.ConnectorReddit, URL: "https://www.reddit.com/r/castles/top.rss?t=day", FetchIntervalH: 24},
	} {
		t.Run(feed.Connector, func(t *testing.T) {
			saved := false
			db := &fakeAPIStore{feed: func(context.Context, string, string) (domain.Feed, error) { return feed, nil }}
			state := &fakeSnapshotStore{putFeed: func(context.Context, domain.Feed) error { saved = true; return nil }}
			queue := &apiQueue{}
			server := &server{store: db, snapshotStore: state, queue: queue}
			got := server.patchFeed(context.Background(), server.requestSnapshot("user"), feed.FeedID, `{"url":"https://www.reddit.com/r/castles/.rss"}`)
			if got.StatusCode != http.StatusBadRequest {
				t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
			}
			if saved || queue.input != nil {
				t.Fatalf("saved = %v, queue input = %#v", saved, queue.input)
			}
		})
	}
}

func TestImportFeedsPreservesMutedFeedSettings(t *testing.T) {
	feedURL := "https://example.com/feed.xml"
	feedID := domain.FeedID(feedURL)
	existing := domain.Feed{
		PK: domain.UserPK("user"), SK: domain.FeedSK(feedID), FeedID: feedID,
		URL: feedURL, CustomTitle: "My title", Tags: []string{"saved"}, Muted: true,
		FetchIntervalH: 24, NextFetchAt: "2026-08-27T12:00:00Z",
	}
	var saved domain.Feed
	db := &fakeAPIStore{feed: func(context.Context, string, string) (domain.Feed, error) { return existing, nil }}
	state := &fakeSnapshotStore{putFeed: func(_ context.Context, feed domain.Feed) error { saved = feed; return nil }}
	queue := &apiQueue{}
	server := &server{store: db, snapshotStore: state, queue: queue}

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", "subscriptions.opml")
	if err != nil {
		t.Fatal(err)
	}
	_, err = part.Write([]byte(`<?xml version="1.0"?><opml version="2.0"><body><outline text="Imported title" xmlUrl="https://example.com/feed.xml" category="imported" sema:interval="1h"/></body></opml>`))
	if err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}

	got := server.importFeeds(context.Background(), server.requestSnapshot("user"), events.APIGatewayV2HTTPRequest{
		Body: body.String(), Headers: map[string]string{"content-type": writer.FormDataContentType()},
	})
	if got.StatusCode != http.StatusAccepted {
		t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
	}
	if !saved.Muted || saved.FetchIntervalH != 24 || saved.NextFetchAt != existing.NextFetchAt {
		t.Fatalf("saved feed settings = %#v", saved)
	}
	if saved.CustomTitle != "My title" || strings.Join(saved.Tags, ",") != "imported,saved" {
		t.Fatalf("saved feed presentation = %#v", saved)
	}
	if queue.input != nil {
		t.Fatalf("muted feed was enqueued: %#v", queue.input)
	}
}

// An import that failed partway still shows the Feeds it saved on the next
// Feed list, so the user can see which were added.
func TestImportThatFailsPartwayShowsItsSavedFeeds(t *testing.T) {
	writeFailure := errors.New("write failed")
	rows := map[string]domain.Feed{}
	state := &fakeSnapshotStore{
		putFeed: func(_ context.Context, feed domain.Feed) error {
			if strings.Contains(feed.URL, "failed") {
				return writeFailure
			}
			rows[feed.FeedID] = feed
			return nil
		},
		feeds: func(context.Context, string) ([]domain.Feed, error) {
			return slices.Collect(maps.Values(rows)), nil
		},
	}
	server := &server{store: &fakeAPIStore{}, snapshotStore: state, queue: &apiQueue{}}
	listedURLs := func() []string {
		t.Helper()
		got := server.getFeeds(context.Background(), server.requestSnapshot("user"))
		var body struct {
			Feeds []domain.Feed `json:"feeds"`
		}
		if err := json.Unmarshal([]byte(got.Body), &body); err != nil || got.StatusCode != http.StatusOK {
			t.Fatalf("feeds = %d %s: %v", got.StatusCode, got.Body, err)
		}
		urls := []string{}
		for _, feed := range body.Feeds {
			urls = append(urls, feed.URL)
		}
		return urls
	}
	if got := listedURLs(); len(got) != 0 {
		t.Fatalf("Feeds before the import = %v", got)
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", "subscriptions.opml")
	if err != nil {
		t.Fatal(err)
	}
	_, err = part.Write([]byte(`<?xml version="1.0"?><opml version="2.0"><body><outline xmlUrl="https://example.com/saved.xml"/><outline xmlUrl="https://example.com/failed.xml"/></body></opml>`))
	if err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	got := server.importFeeds(context.Background(), server.requestSnapshot("user"), events.APIGatewayV2HTTPRequest{
		Body: body.String(), Headers: map[string]string{"content-type": writer.FormDataContentType()},
	})
	if got.StatusCode != http.StatusInternalServerError {
		t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
	}
	if got := listedURLs(); !slices.Equal(got, []string{"https://example.com/saved.xml"}) {
		t.Fatalf("Feeds after the partly failed import = %v, want the saved one", got)
	}
}

func TestEnqueueFeedsJoinsBatchErrors(t *testing.T) {
	first := errors.New("first batch failed")
	second := errors.New("second batch failed")
	queue := &apiQueue{send: func(input *sqs.SendMessageBatchInput) (*sqs.SendMessageBatchOutput, error) {
		if aws.ToString(input.Entries[0].Id) == "feed-0" {
			return nil, first
		}
		return nil, second
	}}
	messages := make([]domain.FeedMessage, 20)
	for index := range messages {
		messages[index] = domain.FeedMessage{User: "user", FeedID: string(rune('a' + index))}
	}
	err := (&server{queue: queue, feedsURL: "queue"}).enqueueFeeds(context.Background(), messages)
	if !errors.Is(err, first) || !errors.Is(err, second) {
		t.Fatalf("enqueue error = %v", err)
	}
}

func TestDecorateExtractionUsesLifetimeFeedCounters(t *testing.T) {
	feeds := []domain.Feed{
		{FeedID: "enough", ItemCount: 10, ExtractionSample: 10, ExtractionFailures: 2, ExtractionQualityTotal: 5.5},
		{FeedID: "new", ItemCount: 4, ExtractionSample: 4, ExtractionQualityTotal: 3.6},
	}
	decorateExtraction(feeds)
	if feeds[0].ExtractionSample != 10 || feeds[0].ExtractionRate == nil || *feeds[0].ExtractionRate != 0.8 || feeds[0].AverageQuality == nil || *feeds[0].AverageQuality != 0.55 {
		t.Fatalf("enough feed stats = %#v", feeds[0])
	}
	if feeds[1].ExtractionSample != 4 || feeds[1].ExtractionRate == nil || *feeds[1].ExtractionRate != 1 || feeds[1].AverageQuality == nil || *feeds[1].AverageQuality != 0.9 {
		t.Fatalf("new feed stats = %#v", feeds[1])
	}
}

func TestDecorateFeedsUsesFeedRowsWithoutScanningItems(t *testing.T) {
	want := []domain.Feed{{FeedID: "enough", ItemCount: 10, ExtractionSample: 10, ExtractionFailures: 2, ExtractionQualityTotal: 5.5}, {FeedID: "new", ItemCount: 4, ExtractionSample: 4, ExtractionQualityTotal: 3.6}}
	decorateExtraction(want)
	got := []domain.Feed{{FeedID: "enough", ItemCount: 10, ExtractionSample: 10, ExtractionFailures: 2, ExtractionQualityTotal: 5.5}, {FeedID: "new", ItemCount: 4, ExtractionSample: 4, ExtractionQualityTotal: 3.6}}
	server := &server{store: &fakeAPIStore{}}
	if err := server.decorateFeeds(context.Background(), "user", got); err != nil {
		t.Fatal(err)
	}
	for index := range want {
		if got[index].ItemCount != want[index].ItemCount || got[index].ExtractionSample != want[index].ExtractionSample {
			t.Fatalf("feed %d counts = %#v, want %#v", index, got[index], want[index])
		}
		if (got[index].ExtractionRate == nil) != (want[index].ExtractionRate == nil) || (got[index].AverageQuality == nil) != (want[index].AverageQuality == nil) {
			t.Fatalf("feed %d optional stats = %#v, want %#v", index, got[index], want[index])
		}
		if got[index].ExtractionRate != nil && (*got[index].ExtractionRate != *want[index].ExtractionRate || *got[index].AverageQuality != *want[index].AverageQuality) {
			t.Fatalf("feed %d distribution = %#v, want %#v", index, got[index], want[index])
		}
	}
}

func TestPrepareItemsLoadsOnlyPageSignals(t *testing.T) {
	server := &server{store: &fakeAPIStore{signalValues: func(_ context.Context, _ string, ids []string) (map[string]int, error) {
		if len(ids) != 2 || ids[0] != "first" || ids[1] != "second" {
			t.Fatalf("signal ids=%v", ids)
		}
		return map[string]int{"first": 1}, nil
	}}}
	items := []domain.Item{{ItemID: "first", Vector: []byte{1}}, {ItemID: "second", Vector: []byte{2}}}
	if err := server.prepareItems(context.Background(), "user", items); err != nil {
		t.Fatal(err)
	}
	if items[0].Signal != 1 || items[1].Signal != 0 || items[0].Vector != nil || items[1].Vector != nil {
		t.Fatalf("prepared items = %#v", items)
	}
}

func TestGetMeUsesProfileSignalCount(t *testing.T) {
	response := (&server{store: &fakeAPIStore{user: func(context.Context, string) (domain.User, error) {
		return domain.User{SignalCount: 12, HeartCount: 3}, nil
	}}}).getMe(context.Background(), "user")
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, body %s", response.StatusCode, response.Body)
	}
	var body struct {
		SignalCount int         `json:"signal_count"`
		HeartCount  int         `json:"heart_count"`
		Profile     domain.User `json:"profile"`
	}
	if err := json.Unmarshal([]byte(response.Body), &body); err != nil {
		t.Fatal(err)
	}
	if body.SignalCount != 12 || body.Profile.SignalCount != 12 || body.HeartCount != 3 {
		t.Fatalf("profile response = %#v", body)
	}
}

func TestPatchMeKeepsGridPreferencesMutuallyExclusive(t *testing.T) {
	for _, test := range []struct {
		name     string
		body     string
		wantTag  string
		wantFeed string
	}{
		{name: "feed clears tag", body: `{"feed_pref":" alpha "}`, wantTag: "", wantFeed: "alpha"},
		{name: "tag clears feed", body: `{"tag_pref":" Tech "}`, wantTag: "tech", wantFeed: ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			var tagValue, feedValue *string
			db := &fakeAPIStore{updateUser: func(_ context.Context, _ string, _ *domain.Order, _, tag, feed *string) error {
				tagValue, feedValue = tag, feed
				return nil
			}}
			got := (&server{store: db}).patchMe(context.Background(), "user", test.body)
			if got.StatusCode != http.StatusOK {
				t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
			}
			if tagValue == nil || feedValue == nil || *tagValue != test.wantTag || *feedValue != test.wantFeed {
				t.Fatalf("preferences=%v %v", tagValue, feedValue)
			}

		})
	}
}

func TestPatchMeValidatesFeedPreference(t *testing.T) {
	server := &server{}
	for _, test := range []struct {
		name string
		body string
	}{
		{name: "interest position too long", body: `{"interest_position":"` + strings.Repeat("界", 257) + `"}`},
		{name: "too long", body: `{"feed_pref":"` + strings.Repeat("x", 129) + `"}`},
		{name: "combined preferences", body: `{"tag_pref":"tech","feed_pref":"alpha"}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := server.patchMe(context.Background(), "user", test.body)
			if got.StatusCode != http.StatusBadRequest {
				t.Fatalf("response = %d, %s", got.StatusCode, got.Body)
			}
		})
	}
}

func TestBehaviourValidatesAndWritesMonotonicRow(t *testing.T) {
	var writes []store.BehaviourEvent
	source := &fakeAPIStore{item: func(context.Context, string, string) (domain.Item, error) {
		return domain.Item{ItemID: "item", Vector: []byte{1}}, nil
	}, recordBehaviour: func(_ context.Context, _ string, item domain.Item, event store.BehaviourEvent) error {
		if item.ItemID != "item" {
			t.Fatal("wrong item")
		}
		writes = append(writes, event)
		return nil
	}}
	s := &server{store: source}
	got := s.itemRoute(context.Background(), s.requestSnapshot("user"), http.MethodPost, "item/behaviour", `{"opened":true,"dwell_ms":31000,"clicked_through":true}`)
	if got.StatusCode != 200 || len(writes) != 1 || !writes[0].Opened || writes[0].DwellMS == nil || *writes[0].DwellMS != 31000 || !writes[0].ClickedThrough {
		t.Fatalf("event=%v response=%v", writes, got)
	}
	got = s.itemRoute(context.Background(), s.requestSnapshot("user"), http.MethodPost, "item/behaviour", `{}`)
	if got.StatusCode != 400 || len(writes) != 1 {
		t.Fatal("empty event accepted")
	}
	got = s.itemRoute(context.Background(), s.requestSnapshot("user"), http.MethodPost, "item/events", `{"shared":true}`)
	if got.StatusCode != 200 || len(writes) != 2 || !writes[1].Shared {
		t.Fatal("share event not written")
	}
}

func TestRetryItemQueuesForcedExtractionAndSummary(t *testing.T) {
	queue := &apiQueue{}
	server := &server{store: &fakeAPIStore{item: func(context.Context, string, string) (domain.Item, error) {
		return domain.Item{ItemID: "item", FeedID: "feed", URL: "https://example.com/story", Title: "Title", PublishedTS: "2026-08-20T12:00:00Z"}, nil
	}}, queue: queue, itemsURL: "items-queue"}
	response := server.itemRoute(context.Background(), server.requestSnapshot("user"), http.MethodPost, "item/retry", "")
	if response.StatusCode != http.StatusAccepted || queue.input == nil || aws.ToString(queue.input.QueueUrl) != "items-queue" || len(queue.input.Entries) != 1 {
		t.Fatalf("response = %d %s, queue = %#v", response.StatusCode, response.Body, queue.input)
	}
	var message domain.ItemMessage
	if err := json.Unmarshal([]byte(aws.ToString(queue.input.Entries[0].MessageBody)), &message); err != nil {
		t.Fatal(err)
	}
	if !message.Reprocess || !message.ForceExtract || !message.ForceSummary || message.ItemID != "item" {
		t.Fatalf("retry message = %#v", message)
	}
}

func TestGridEndpointsRejectInvalidFetchWindows(t *testing.T) {
	for _, query := range []map[string]string{
		{"fetched_from": "2026-09-07T07:00:00Z"},
		{"fetched_before": "2026-09-08T07:00:00Z"},
		{"fetched_from": "yesterday", "fetched_before": "today"},
		{"fetched_from": "2026-09-07T07:00:00Z", "fetched_before": "2026-09-07T07:00:00Z"},
		{"fetched_from": "2026-09-08T07:00:00Z", "fetched_before": "2026-09-07T07:00:00Z"},
	} {
		s := &server{}
		for _, response := range []events.APIGatewayV2HTTPResponse{
			s.getItems(context.Background(), s.requestSnapshot("user"), query),
			s.getStories(context.Background(), s.requestSnapshot("user"), query),
		} {
			if response.StatusCode != http.StatusBadRequest {
				t.Fatalf("query %#v: response = %#v", query, response)
			}
		}
	}
}

func TestListEndpointsRejectRemovedParameters(t *testing.T) {
	for _, key := range []string{"published_from", "published_before", "unkept", "ascending", "tonight_before"} {
		for _, value := range []string{"", "true", "2026-09-07T00:00:00Z"} {
			s := &server{}
			query := map[string]string{key: value}
			for _, got := range []events.APIGatewayV2HTTPResponse{
				s.getItems(context.Background(), s.requestSnapshot("user"), query),
				s.getFeedItemCounts(context.Background(), s.requestSnapshot("user"), query),
			} {
				if got.StatusCode != http.StatusBadRequest {
					t.Fatalf("query %#v: response = %#v", query, got)
				}
			}
		}
	}
}

func TestFeedCountsRejectsInvalidFetchWindow(t *testing.T) {
	for _, query := range []map[string]string{
		{"fetched_from": "invalid"},
		{"fetched_from": "2026-09-07T00:00:00Z", "fetched_before": "2026-09-06T00:00:00Z"},
		{"fetched_before": "2026-09-07T00:00:00Z"},
	} {
		s := &server{}
		got := s.getFeedItemCounts(context.Background(), s.requestSnapshot("user"), query)
		if got.StatusCode != http.StatusBadRequest {
			t.Fatalf("response = %#v", got)
		}
	}
}

func TestFeedCountsAppliesFetchWindow(t *testing.T) {
	db := &fakeAPIStore{feedItemCounts: func(_ context.Context, _ string, window domain.FetchWindow, _ map[string]bool) (map[string]domain.FeedItemCount, error) {
		count := 3
		if !window.From.IsZero() {
			if domain.Timestamp(window.From) != "2026-09-07T00:00:00.000000000Z" || domain.Timestamp(window.Before) != "2026-09-08T00:00:00.000000000Z" {
				t.Fatal("incorrect window")
			}
			count = 1
		}
		return map[string]domain.FeedItemCount{"feed": {All: count, Unread: count}}, nil
	}}
	s := &server{store: db, snapshotStore: withFeeds([]domain.Feed{{FeedID: "feed"}})}
	for _, test := range []struct {
		query map[string]string
		want  int
	}{
		{nil, 3},
		{map[string]string{"fetched_from": "2026-09-07T00:00:00Z", "fetched_before": "2026-09-08T00:00:00Z"}, 1},
	} {
		got := s.getFeedItemCounts(context.Background(), s.requestSnapshot("user"), test.query)
		var body struct {
			Feeds map[string]domain.FeedItemCount `json:"feeds"`
		}
		if got.StatusCode != http.StatusOK {
			t.Fatalf("response = %#v", got)
		}
		if err := json.Unmarshal([]byte(got.Body), &body); err != nil {
			t.Fatal(err)
		}
		if body.Feeds["feed"].All != test.want || body.Feeds["feed"].Unread != test.want {
			t.Fatalf("counts = %#v", body.Feeds)
		}
	}
}

func TestFeedCountsOmitsDeletedFeeds(t *testing.T) {
	db := &fakeAPIStore{feedItemCounts: func(context.Context, string, domain.FetchWindow, map[string]bool) (map[string]domain.FeedItemCount, error) {
		return map[string]domain.FeedItemCount{"current": {All: 1}, "deleted": {All: 1}}, nil
	}}
	s := &server{store: db, snapshotStore: withFeeds([]domain.Feed{{FeedID: "current"}})}
	got := s.getFeedItemCounts(context.Background(), s.requestSnapshot("user"), nil)
	var body struct {
		Feeds map[string]domain.FeedItemCount `json:"feeds"`
	}
	if err := json.Unmarshal([]byte(got.Body), &body); err != nil {
		t.Fatal(err)
	}
	if got.StatusCode != http.StatusOK || len(body.Feeds) != 1 || body.Feeds["current"].All != 1 {
		t.Fatalf("response = %#v", got)
	}
}

func TestPatchMeTrimsAndBoundsInterestPosition(t *testing.T) {
	for _, length := range []int{256, 257} {
		var updated *string
		db := &fakeAPIStore{updateUser: func(_ context.Context, _ string, _ *domain.Order, position, _, _ *string) error {
			updated = position
			return nil
		}}
		value := strings.Repeat("界", length)
		body, _ := json.Marshal(map[string]string{"interest_position": "  " + value + "  "})
		got := (&server{store: db}).patchMe(context.Background(), "user", string(body))
		if length == 257 {
			if got.StatusCode != http.StatusBadRequest || !strings.Contains(got.Body, "interest_position must be at most 256 characters") || updated != nil {
				t.Fatalf("response = %#v", got)
			}
		} else if got.StatusCode != http.StatusOK || updated == nil || *updated != value {
			t.Fatalf("response = %#v, update = %#v", got, updated)
		}
	}
}

type searchEmbedder struct{}

func (searchEmbedder) Embed(context.Context, string) ([]float32, error) {
	return []float32{1}, nil
}

type searchVectors struct {
	vectorstore.Store
	limit int
}

func (s *searchVectors) Query(_ context.Context, _ string, _ []float32, limit int, _ int64) ([]vectorstore.Match, error) {
	s.limit = limit
	return []vectorstore.Match{
		{Key: "other-live", Similarity: 99},
		{Key: "other-archive", Similarity: 98},
		{Key: "selected-live", Similarity: 90},
		{Key: "selected-archive", Similarity: 89},
		{Key: "untagged-live", Similarity: 80},
		{Key: "untagged-archive", Similarity: 79},
	}, nil
}

func TestGetSearchScope(t *testing.T) {
	for _, test := range []struct {
		name, tag, feed, wantFeed string
		status                    int
	}{
		{name: "tag", tag: "tech", wantFeed: "selected", status: http.StatusOK},
		{name: "feed", feed: "selected", wantFeed: "selected", status: http.StatusOK},
		{name: "untagged", tag: "__untagged", wantFeed: "untagged", status: http.StatusOK},
		{name: "empty scope", tag: "missing", status: http.StatusOK},
		{name: "unscoped", status: http.StatusOK},
		{name: "combined", tag: "tech", feed: "selected", status: http.StatusBadRequest},
		{name: "invalid tag", tag: strings.Repeat("x", 33), status: http.StatusBadRequest},
	} {
		t.Run(test.name, func(t *testing.T) {
			rows := []domain.Item{}
			for _, feed := range []string{"other", "selected", "untagged"} {
				for _, kind := range []string{"live", "archive"} {
					row := domain.Item{ItemID: feed + "-" + kind, FeedID: feed, TTL: time.Now().Add(time.Hour).Unix(), SK: "I#" + feed}
					if kind == "archive" {
						row.TTL = 0
						row.SK = "A#" + feed
						row.Archived = true
					}
					rows = append(rows, row)
				}
			}
			db := &fakeAPIStore{
				searchItems: func(_ context.Context, _ string, prefix string, _ []string, limit int, allowed map[string]bool) ([]domain.Item, error) {
					result := []domain.Item{}
					for _, row := range rows {
						if !strings.HasPrefix(row.SK, prefix) || (allowed != nil && !allowed[row.FeedID]) {
							continue
						}
						row.ItemID = "keyword-" + row.ItemID
						result = append(result, row)
						if len(result) == limit {
							break
						}
					}
					return result, nil
				},
				resolve: func(_ context.Context, _ string, ids []string, _ map[string]bool) ([]domain.Item, error) {
					result := []domain.Item{}
					for _, id := range ids {
						for _, row := range rows {
							if row.ItemID == id {
								result = append(result, row)
							}
						}
					}
					return result, nil
				},
			}
			vectors := &searchVectors{}
			s := &server{store: db, snapshotStore: withFeeds([]domain.Feed{
				{FeedID: "selected", Tags: []string{"tech"}},
				{FeedID: "other", Tags: []string{"other"}},
				{FeedID: "untagged"},
			}), embedder: searchEmbedder{}, vectors: vectors,
			}
			got := s.getSearch(context.Background(), s.requestSnapshot("user"), map[string]string{"q": "topic", "limit": "2", "tag": test.tag, "feed": test.feed})
			if got.StatusCode != test.status {
				t.Fatalf("status = %d, body = %s", got.StatusCode, got.Body)
			}
			if test.status != http.StatusOK {
				return
			}
			var body struct {
				Matches   searchGroup `json:"matches"`
				Related   searchGroup `json:"related"`
				Available bool        `json:"semantic_available"`
			}
			if err := json.Unmarshal([]byte(got.Body), &body); err != nil {
				t.Fatal(err)
			}
			if !body.Available {
				t.Fatal("semantic search unavailable")
			}
			for _, items := range [][]domain.Item{body.Matches.Window, body.Matches.Archive, body.Related.Window, body.Related.Archive} {
				want := 1
				if test.name == "empty scope" {
					want = 0
				}
				if test.name == "unscoped" {
					continue
				}
				if len(items) != want {
					t.Fatalf("items = %#v, want %d; body = %s", items, want, got.Body)
				}
				for _, item := range items {
					if item.FeedID != test.wantFeed {
						t.Fatalf("out of scope item: %#v", item)
					}
				}
			}
			if test.name == "unscoped" {
				if vectors.limit != 2 || len(body.Matches.Window) != 2 || len(body.Related.Window)+len(body.Related.Archive) != 2 {
					t.Fatalf("unscoped search changed: limit = %d, body = %s", vectors.limit, got.Body)
				}
			} else if vectors.limit <= 2 {
				t.Fatalf("scoped candidate limit = %d", vectors.limit)
			}
		})
	}
}

func TestBuryRejectsKeptItems(t *testing.T) {
	for _, live := range []bool{true, false} {
		t.Run(fmt.Sprintf("live=%t", live), func(t *testing.T) {
			item := domain.Item{PK: "U#user", SK: "A#archive", ItemID: "item", Vector: []byte{1}}
			if live {
				item.SK = "I#live"
				item.ArchiveSK = "A#archive"
				item.TTL = time.Now().Add(time.Hour).Unix()
			}
			db := &fakeAPIStore{item: func(context.Context, string, string) (domain.Item, error) {
				if !live {
					return domain.Item{}, store.ErrNotFound
				}
				return item, nil
			}, archiveItem: func(context.Context, string, string) (domain.Item, error) { return item, nil }}
			state := &fakeSnapshotStore{setSignal: func(context.Context, string, domain.Item, int) error { t.Fatal("bury must not write"); return nil }}
			s := &server{store: db, snapshotStore: state}
			got := s.itemRoute(context.Background(), s.requestSnapshot("user"), http.MethodPost, "item/signal", `{"value":-1}`)
			if got.StatusCode != http.StatusConflict {
				t.Fatalf("got %d: %s", got.StatusCode, got.Body)
			}
		})
	}
}
