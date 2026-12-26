package domain

import "testing"

// The expected hashes were computed outside this package. A new formula would
// bring entries that Feeds still list back as new Items (ADR 0008).
func TestItemIDIsStable(t *testing.T) {
	for _, test := range []struct{ name, guid, url, want string }{
		{"entry ID", " post-1 ", "https://example.com/Post", "baf11852214bc39b58b0e669601fbdd0"},
		{"link when there is no entry ID", "", "https://EXAMPLE.com/Post#comments", "463ed6dbb0280e275d606d9680fa0d75"},
	} {
		if got := ItemID("feed", test.guid, test.url); got != test.want {
			t.Errorf("%s: ItemID = %q, want %q", test.name, got, test.want)
		}
	}
}

func TestNormalizeURLDropsTheFragmentAndLowersTheHost(t *testing.T) {
	if got, want := NormalizeURL(" https://EXAMPLE.com/Post?Q=1#comments "), "https://example.com/Post?Q=1"; got != want {
		t.Fatalf("NormalizeURL = %q, want %q", got, want)
	}
}

func TestItemLinkKnownSKSeparatesFeedsAndFragments(t *testing.T) {
	for _, test := range []struct{ name, feedID, link, want string }{
		{"a changelog entry", "feed", "https://example.com/changes#v1", "KNOWNLINK#e7a6131f07c49df7ad3aa34126f8942d"},
		{"the next entry on the page", "feed", "https://example.com/changes#v2", "KNOWNLINK#2e80cc50698d94e61222b2b3ce31c0f2"},
		{"the same link in another Feed", "other", "https://example.com/changes#v1", "KNOWNLINK#5632acc55aeb2608756a5838bced10a7"},
	} {
		if got := ItemLinkKnownSK(test.feedID, test.link); got != test.want {
			t.Errorf("%s: ItemLinkKnownSK = %q, want %q", test.name, got, test.want)
		}
	}
}
