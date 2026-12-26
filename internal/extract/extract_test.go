package extract

import (
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

func TestSanitize(t *testing.T) {
	base, _ := url.Parse("https://example.com/news/story")
	raw := `<article><script>alert(1)</script><p>Hello <strong>world</strong>.</p><a href="/more">More</a><img src="img.jpg" onerror="bad()"><iframe src="bad"></iframe></article>`
	got, err := Sanitize(raw, base)
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{"script", "iframe", "onerror"} {
		if strings.Contains(got, forbidden) {
			t.Fatalf("sanitized content contains %q: %s", forbidden, got)
		}
	}
	if !strings.Contains(got, `href="https://example.com/more"`) || !strings.Contains(got, `src="https://example.com/news/img.jpg"`) {
		t.Fatalf("relative URLs were not resolved: %s", got)
	}
}

func TestExtractionV2PreservesStructureAndPrunesBoilerplate(t *testing.T) {
	base, _ := url.Parse("https://example.com/posts/story")
	raw := `<article>
		<p>` + strings.Repeat("A useful opening sentence with enough article prose. ", 20) + `</p>
		<pre><code class="language-go highlighted">func main() { println("ok") }</code></pre>
		<table><thead><tr><th scope="col">Year</th><th>Value</th></tr></thead><tbody><tr><td>2026</td><td>42</td></tr></tbody></table>
		<figure><img data-src="images/lazy.jpg" data-srcset="images/small.jpg 640w, images/large.jpg 1600w, images/huge.jpg 2400w"><figcaption>Useful chart</figcaption></figure>
		<div class="newsletter-signup"><p>Subscribe to our newsletter and read related posts.</p></div>
	</article>`
	result, err := FeedContent(raw, base)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`class="language-go"`, "<pre>", "<code", "<table>", "<thead>", "<tbody>", "<figure>", "<figcaption>", `src="https://example.com/posts/images/large.jpg"`} {
		if !strings.Contains(result.HTML, want) {
			t.Fatalf("extracted HTML missing %q: %s", want, result.HTML)
		}
	}
	for _, unwanted := range []string{"newsletter-signup", "Subscribe to our newsletter", "huge.jpg"} {
		if strings.Contains(result.HTML, unwanted) {
			t.Fatalf("extracted HTML contains %q: %s", unwanted, result.HTML)
		}
	}
	if result.Quality <= 0.3 || result.Quality > 1 {
		t.Fatalf("quality = %f, want readable range", result.Quality)
	}
}

func TestMediaCardsAreProviderLinksWithoutThirdPartyLoadsAfterResolution(t *testing.T) {
	base, _ := url.Parse("https://example.com/story")
	raw := `<p>` + strings.Repeat("Article prose. ", 50) + `</p><iframe title="A useful talk" src="https://www.youtube-nocookie.com/embed/abc123"></iframe><iframe src="https://tracker.example/ad"></iframe>`
	cleaned, err := Sanitize(raw, base)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`class="media-card"`,
		`loading="lazy" referrerpolicy="no-referrer"`,
		`data-provider="YouTube"`,
		`href="https://www.youtube.com/watch?v=abc123"`,
		`title="A useful talk"`,
		`class="media-card-thumbnail"`,
		`class="video-card-play" aria-hidden="true"`,
		`class="video-provider-strip"><b>YOUTUBE</b><i></i><span>www.youtube.com/watch?v=abc123</span><strong>Watch<span class="media-card-open" aria-hidden="true"></span></strong>`,
	} {
		if !strings.Contains(cleaned, want) {
			t.Fatalf("media card missing %q: %s", want, cleaned)
		}
	}
	if strings.Contains(cleaned, "tracker.example") || strings.Contains(cleaned, "<iframe") {
		t.Fatalf("unknown embed survived: %s", cleaned)
	}
	resolved, failures := ResolveMediaCards(cleaned, func(card MediaCard) (string, error) {
		if card.Provider != "YouTube" || card.ThumbnailURL == "" {
			t.Fatalf("card = %#v", card)
		}
		return "/media/user/item/embed-0.webp", nil
	})
	resolvedThumbnail := `<span class="media-card-thumbnail"><span class="video-card-play" aria-hidden="true"></span><img src="/media/user/item/embed-0.webp" alt="" loading="lazy" referrerpolicy="no-referrer"/></span>`
	if len(failures) != 0 || !strings.Contains(resolved, resolvedThumbnail) || strings.Contains(resolved, "i.ytimg.com") || strings.Contains(resolved, "data-thumbnail") {
		t.Fatalf("resolved card = %s, failures = %v", resolved, failures)
	}

	compact, failures := ResolveMediaCards(cleaned, func(MediaCard) (string, error) { return "", fmt.Errorf("offline") })
	if len(failures) != 1 || strings.Contains(compact, "<img") || strings.Contains(compact, "i.ytimg.com") || !strings.Contains(compact, `class="video-provider-strip"`) {
		t.Fatalf("compact card = %s, failures = %v", compact, failures)
	}
}

func TestResolveBodyImagesRewritesEligibleImagesAndPreservesFailures(t *testing.T) {
	offline := errors.New("offline")
	raw := `<figure><img src="https://publisher.example/chart.png" srcset="https://publisher.example/chart-small.png 400w, https://publisher.example/chart.png 800w" sizes="100vw" alt="A chart" title="Quarterly results" width="800" height="600" loading="lazy"></figure>` +
		`<p><img src="https://publisher.example/offline.png" srcset="https://publisher.example/offline-small.png 400w" sizes="50vw" alt="Offline"></p>` +
		`<a class="media-card" href="https://youtube.example/watch"><span class="media-card-thumbnail"><img src="https://video.example/poster.jpg" srcset="https://video.example/poster-large.jpg 2x"></span></a>` +
		`<img src="data:image/png;base64,abc" alt="Inline"><img src="/relative.png" alt="Relative"><img alt="Empty">`
	var images []BodyImage
	resolved, failures := ResolveBodyImages(raw, 1, func(image BodyImage) (string, error) {
		images = append(images, image)
		if image.URL == "https://publisher.example/offline.png" {
			return "", offline
		}
		return "https://content.example/media/user/item/body-0.webp", nil
	})

	if len(images) != 2 || images[0] != (BodyImage{Index: 0, URL: "https://publisher.example/chart.png"}) || images[1] != (BodyImage{Index: 1, URL: "https://publisher.example/offline.png"}) {
		t.Fatalf("resolved images = %#v", images)
	}
	if len(failures) != 1 || !errors.Is(failures[0], offline) {
		t.Fatalf("failures = %v", failures)
	}
	success := `<img src="https://content.example/media/user/item/body-0.webp" alt="A chart" title="Quarterly results" width="800" height="600" loading="lazy"/>`
	if !strings.Contains(resolved, success) {
		t.Fatalf("successful image was not rewritten with its attributes preserved: %s", resolved)
	}
	for _, unchanged := range []string{
		`<img src="https://publisher.example/offline.png" srcset="https://publisher.example/offline-small.png 400w" sizes="50vw" alt="Offline"/>`,
		`<img src="https://video.example/poster.jpg" srcset="https://video.example/poster-large.jpg 2x"/>`,
		`<img src="data:image/png;base64,abc" alt="Inline"/>`,
		`<img src="/relative.png" alt="Relative"/>`,
		`<img alt="Empty"/>`,
	} {
		if !strings.Contains(resolved, unchanged) {
			t.Errorf("resolved HTML does not preserve %q: %s", unchanged, resolved)
		}
	}
	if strings.Contains(resolved, "chart-small.png") || strings.Contains(resolved, `sizes="100vw"`) {
		t.Fatalf("successful image kept responsive candidates: %s", resolved)
	}
}

func TestResolveBodyImagesStopsAtMaximumWhetherImagesResolveOrFail(t *testing.T) {
	buildImages := func() string {
		var raw strings.Builder
		for index := range MaxBodyImages + 2 {
			fmt.Fprintf(&raw, `<img src="https://publisher.example/%d.png">`, index)
		}
		return raw.String()
	}

	t.Run("successes", func(t *testing.T) {
		calls := 0
		resolved, failures := ResolveBodyImages(buildImages(), 1, func(image BodyImage) (string, error) {
			calls++
			return fmt.Sprintf("https://content.example/%d.webp", image.Index), nil
		})
		if calls != MaxBodyImages || len(failures) != 0 {
			t.Fatalf("calls, failures = %d, %v", calls, failures)
		}
		if !strings.Contains(resolved, fmt.Sprintf(`src="https://content.example/%d.webp"`, MaxBodyImages-1)) || !strings.Contains(resolved, fmt.Sprintf(`src="https://publisher.example/%d.png"`, MaxBodyImages)) {
			t.Fatalf("maximum was not applied at image %d: %s", MaxBodyImages, resolved)
		}
	})

	t.Run("attempts", func(t *testing.T) {
		calls := 0
		resolved, failures := ResolveBodyImages(buildImages(), 1, func(BodyImage) (string, error) {
			calls++
			return "", errors.New("unavailable")
		})
		if calls != MaxBodyImages || len(failures) != MaxBodyImages {
			t.Fatalf("calls, failures = %d, %d", calls, len(failures))
		}
		if !strings.Contains(resolved, fmt.Sprintf(`src="https://publisher.example/%d.png"`, MaxBodyImages+1)) {
			t.Fatalf("images after the attempt cap were changed: %s", resolved)
		}
	})
}

func TestResolveBodyImagesKeepsDocumentOrderWhenLaterImagesFinishFirst(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		raw := `<p>Zero <img src="https://publisher.example/a.png"></p><img src="https://publisher.example/b.png">` +
			`<img src="https://publisher.example/c.png"><img src="https://publisher.example/d.png">`
		delays := map[string]time.Duration{"a": 4 * time.Second, "b": 3 * time.Second, "c": 2 * time.Second, "d": time.Second}
		var mu sync.Mutex
		var finished []string
		resolved, failures := ResolveBodyImages(raw, 4, func(image BodyImage) (string, error) {
			name := strings.TrimSuffix(strings.TrimPrefix(image.URL, "https://publisher.example/"), ".png")
			time.Sleep(delays[name])
			mu.Lock()
			finished = append(finished, name)
			mu.Unlock()
			if name == "b" || name == "d" {
				return "", fmt.Errorf("%s is image %d", name, image.Index)
			}
			return fmt.Sprintf("https://content.example/%s-%d.webp", name, image.Index), nil
		})
		if !slices.Equal(finished, []string{"d", "c", "b", "a"}) {
			t.Fatalf("finish order = %v, want the last image first", finished)
		}
		want := `<p>Zero <img src="https://content.example/a-0.webp"/></p><img src="https://publisher.example/b.png"/>` +
			`<img src="https://content.example/c-2.webp"/><img src="https://publisher.example/d.png"/>`
		if resolved != want {
			t.Fatalf("resolved = %s\nwant %s", resolved, want)
		}
		if len(failures) != 2 || failures[0].Error() != "b is image 1" || failures[1].Error() != "d is image 3" {
			t.Fatalf("failures = %v, want b then d", failures)
		}
	})
}

func TestEmbedDisplayURLStripsSchemeAndTrailingSlash(t *testing.T) {
	for raw, want := range map[string]string{
		"https://www.youtube.com/watch?v=abc": "www.youtube.com/watch?v=abc",
		"http://vimeo.com/98765/":             "vimeo.com/98765",
	} {
		if got := embedDisplayURL(raw); got != want {
			t.Errorf("embedDisplayURL(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestArticleExtractionRetainsYouTubeEmbed(t *testing.T) {
	base, _ := url.Parse("https://example.com/story")
	document := []byte(`<html><head><title>Video story</title></head><body><article><p>` + strings.Repeat("Substantial article prose before the video. ", 50) + `</p><iframe title="Field report" src="https://www.youtube.com/embed/video42"></iframe><p>` + strings.Repeat("More reporting after the video. ", 30) + `</p></article></body></html>`)
	result, err := Article(document, base)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(result.HTML, `class="media-card"`) || !strings.Contains(result.HTML, "video42") {
		t.Fatalf("article extraction dropped embed: %s", result.HTML)
	}
}

func TestVimeoCardDefersThumbnailResolutionToWorker(t *testing.T) {
	base, _ := url.Parse("https://example.com/story")
	cleaned, err := Sanitize(`<iframe title="Documentary" src="https://player.vimeo.com/video/98765"></iframe>`, base)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`data-provider="Vimeo"`, `title="Documentary"`, `<b>VIMEO</b>`, `<span>vimeo.com/98765</span>`, `<strong>Watch`, `class="video-card-play"`} {
		if !strings.Contains(cleaned, want) {
			t.Fatalf("Vimeo card missing %q: %s", want, cleaned)
		}
	}
	if strings.Contains(cleaned, "<img") || strings.Contains(cleaned, "data-thumbnail-url") {
		t.Fatalf("Vimeo card unexpectedly has a thumbnail: %s", cleaned)
	}
	called := false
	resolved, failures := ResolveMediaCards(cleaned, func(card MediaCard) (string, error) {
		called = true
		if card.Provider != "Vimeo" || card.URL != "https://vimeo.com/98765" || card.ThumbnailURL != "" {
			t.Fatalf("card = %#v", card)
		}
		return "/media/user/item/embed-0.webp", nil
	})
	if !called || len(failures) != 0 || !strings.Contains(resolved, `/media/user/item/embed-0.webp`) {
		t.Fatalf("resolved = %q, failures = %v", resolved, failures)
	}
}

func TestArticleCapturesMetadataAndQuality(t *testing.T) {
	base, _ := url.Parse("https://example.com/story")
	document := []byte(`<html><head><title>Metadata story</title><meta name="author" content="Ada Lovelace"><meta property="article:published_time" content="2026-08-20T12:30:00Z"></head><body><article><h1>Metadata story</h1><p>` + strings.Repeat("Substantial readable article text. ", 80) + `</p><p>Second paragraph completes the extraction.</p></article><aside>` + strings.Repeat("navigation ", 100) + `</aside></body></html>`)
	result, err := Article(document, base)
	if err != nil {
		t.Fatal(err)
	}
	if result.Author != "Ada Lovelace" || result.DisplayDate != "2026-08-20T12:30:00Z" || result.Quality <= 0.3 || result.Quality > 1 {
		t.Fatalf("result metadata/quality = %#v", result)
	}
}

func TestQualityRegressionBaselines(t *testing.T) {
	paragraphs := func(count, words int, linked bool) string {
		var body strings.Builder
		for range count {
			text := strings.Repeat("word ", words)
			if linked {
				text = `<a href="https://example.com">` + text + `</a>`
			}
			body.WriteString("<p>" + text + "</p>")
		}
		return body.String()
	}
	tests := []struct {
		name      string
		html      string
		pageWords int
		baseline  float64
	}{
		{name: "complete article", html: paragraphs(5, 10, false), pageWords: 50, baseline: 1},
		{name: "half page coverage", html: paragraphs(5, 10, false), pageWords: 100, baseline: 0.75},
		{name: "link dense result", html: paragraphs(5, 10, true), pageWords: 50, baseline: 0.7},
		{name: "thin result", html: paragraphs(1, 10, false), pageWords: 100, baseline: 0.39},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := Quality(test.html, test.pageWords); got != test.baseline {
				t.Fatalf("quality = %.4f, baseline %.4f", got, test.baseline)
			}
		})
	}
}

func TestSummary(t *testing.T) {
	long := strings.Repeat("word ", 100)
	got := Summary("<p>"+long+"</p>", "fallback")
	if len([]rune(got)) > 401 || !strings.HasSuffix(got, "…") {
		t.Fatalf("summary not truncated at a word boundary: %q", got)
	}
	if got := Summary("", "<p>fallback text</p>"); got != "fallback text" {
		t.Fatalf("fallback summary = %q", got)
	}
}

func TestIsLinkblogEntry(t *testing.T) {
	commentary := func(length int) string { return `<p>` + strings.Repeat("x", length) + `</p>` }
	tests := []struct {
		name    string
		itemURL string
		siteURL string
		raw     string
		want    bool
	}{
		{name: "Daring Fireball", itemURL: "https://corporate.walmart.com/news", siteURL: "https://daringfireball.net/", raw: commentary(709), want: true},
		{name: "Hacker News", itemURL: "https://example.com/article", siteURL: "https://news.ycombinator.com/", raw: commentary(150)},
		{name: "Show HN", itemURL: "https://example.com/project", siteURL: "https://news.ycombinator.com/", raw: commentary(4000), want: true},
		{name: "same site", itemURL: "https://example.com/article", siteURL: "https://example.com/", raw: commentary(700)},
		{name: "subdomain", itemURL: "https://www.example.com/article", siteURL: "https://example.com/", raw: commentary(700)},
		{name: "blank site URL", itemURL: "https://example.com/article", raw: commentary(700)},
		{name: "unparseable item URL", itemURL: "://bad", siteURL: "https://example.com/", raw: commentary(700)},
		{name: "empty content", itemURL: "https://example.com/article", siteURL: "https://feed.example.org/"},
		{name: "exact floor", itemURL: "https://example.com/article", siteURL: "https://example.org/", raw: commentary(LinkblogCommentaryMinRunes)},
		{name: "over floor", itemURL: "https://example.com/article", siteURL: "https://example.org/", raw: commentary(LinkblogCommentaryMinRunes + 1), want: true},
		{name: "fallback different IP hosts", itemURL: "http://192.0.2.1/article", siteURL: "http://192.0.2.2/", raw: commentary(700), want: true},
		{name: "fallback same IP host", itemURL: "http://192.0.2.1/article", siteURL: "http://192.0.2.1/", raw: commentary(700)},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := IsLinkblogEntry(test.itemURL, test.siteURL, test.raw); got != test.want {
				t.Fatalf("IsLinkblogEntry() = %v, want %v", got, test.want)
			}
		})
	}
}

func TestDeduplicateLeadImage(t *testing.T) {
	const source = "https://cdn.example.com/lead.jpg"
	tests := []struct {
		name    string
		raw     string
		source  string
		want    string
		changed bool
	}{
		{name: "direct", raw: `<img src="https://cdn.example.com/lead.jpg"><p>Body</p>`, want: `<p>Body</p>`, changed: true},
		{name: "image only wrapper", raw: `<figure><a href="https://example.com"><img src="https://cdn.example.com/lead.jpg"></a></figure><p>Body</p>`, want: `<p>Body</p>`, changed: true},
		{name: "different image", raw: `<img src="https://cdn.example.com/other.jpg"><p>Body</p>`},
		{name: "image after text", raw: `<p>Introduction</p><img src="https://cdn.example.com/lead.jpg">`, want: `<p>Introduction</p>`, changed: true},
		{name: "nested wrappers", raw: `<div><figure><a href="https://example.com"><img src="https://cdn.example.com/lead.jpg"></a></figure></div><p>Body</p>`, want: `<p>Body</p>`, changed: true},
		{name: "container with text", raw: `<p>Before<img src="https://cdn.example.com/lead.jpg"> after</p>`, want: `<p>Before after</p>`, changed: true},
		{name: "gallery", raw: `<div><img src="https://cdn.example.com/lead.jpg"><img src="https://cdn.example.com/two.jpg"><img src="https://cdn.example.com/three.jpg"></div>`, want: `<div><img src="https://cdn.example.com/two.jpg"/><img src="https://cdn.example.com/three.jpg"/></div>`, changed: true},
		{name: "captioned figure marks the copy", raw: `<p>Intro</p><figure><img src="https://cdn.example.com/lead.jpg"><figcaption>Lead caption</figcaption></figure>`, want: `<p>Intro</p><figure><img src="https://cdn.example.com/lead.jpg" data-lead-image=""/><figcaption>Lead caption</figcaption></figure>`, changed: true},
		{name: "captioned figure marks only the matching image", raw: `<figure><img src="https://cdn.example.com/other.jpg"><figcaption>Other</figcaption></figure><figure><a href="https://example.com"><img src="https://cdn.example.com/lead.jpg"></a><figcaption>Lead</figcaption></figure><img src="https://cdn.example.com/two.jpg">`, want: `<figure><img src="https://cdn.example.com/other.jpg"/><figcaption>Other</figcaption></figure><figure><a href="https://example.com"><img src="https://cdn.example.com/lead.jpg" data-lead-image=""/></a><figcaption>Lead</figcaption></figure><img src="https://cdn.example.com/two.jpg"/>`, changed: true},
		{name: "captioned figure of a different image", raw: `<figure><img src="https://cdn.example.com/other.jpg"><figcaption>Other</figcaption></figure>`},
		{name: "empty body", source: source},
		{name: "empty source", raw: `<img src="https://cdn.example.com/lead.jpg">`, source: " "},
		{name: "equivalent URL", raw: `<img src="https://cdn.example.com/lead%20image.jpg"><p>Body</p>`, source: "https://cdn.example.com/lead image.jpg", want: `<p>Body</p>`, changed: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			testSource := test.source
			if testSource == "" {
				testSource = source
			}
			cleaned, changed := DeduplicateLeadImage(test.raw, testSource)
			if changed != test.changed {
				t.Fatalf("changed = %v, want %v; body = %s", changed, test.changed, cleaned)
			}
			if changed {
				if cleaned != test.want {
					t.Fatalf("cleaned body = %s, want %s", cleaned, test.want)
				}
			} else if cleaned != test.raw {
				t.Fatalf("unchanged body = %s, want %s", cleaned, test.raw)
			}
		})
	}
}

func TestDeduplicateLeadImageRedditTable(t *testing.T) {
	const source = "https://external-preview.redd.it/lead.png?width=640&crop=smart"
	raw := `<table><tr><td> <a href="https://example.com/post"><img src="https://external-preview.redd.it/lead.png?width=640&amp;crop=smart"></a> </td><td> submitted by <a href="https://reddit.com/u/GaryWray">/u/GaryWray</a> <br> <a href="https://example.com/link">[link]</a> <a href="https://reddit.com/comments/1">[comments]</a> </td></tr></table>`

	cleaned, changed := DeduplicateLeadImage(raw, source)
	if !changed {
		t.Fatal("lead image was not removed")
	}
	for _, want := range []string{"<table>", "/u/GaryWray", "[link]", "[comments]"} {
		if !strings.Contains(cleaned, want) {
			t.Fatalf("cleaned body missing %q: %s", want, cleaned)
		}
	}
	if strings.Contains(cleaned, "<img") || strings.Contains(cleaned, "https://example.com/post") || strings.Count(cleaned, "<td") != 1 || strings.Count(cleaned, "<a ") != 3 {
		t.Fatalf("lead image cell was not pruned: %s", cleaned)
	}
}

func TestSelectSrcsetKeepsCommasInsideCandidateURLs(t *testing.T) {
	base, _ := url.Parse("https://newsletter.example.com/p/story")
	const prefix = "https://cdn.example.com/image/fetch/$s_!zWz0!,w_"
	const suffix = ",c_limit,f_auto,q_auto:good,fl_progressive:steep/https%3A%2F%2Fassets.example.com%2Fhero.png"
	raw := prefix + "424" + suffix + " 424w, " + prefix + "848" + suffix + " 848w, " + prefix + "1456" + suffix + " 1456w"
	selected, candidates := selectSrcset(raw, base)
	if want := prefix + "1456" + suffix; selected != want {
		t.Fatalf("selected = %q, want %q", selected, want)
	}
	if len(candidates) != 3 {
		t.Fatalf("candidates = %#v, want three entries", candidates)
	}
	for index, width := range []string{"424", "848", "1456"} {
		if want := prefix + width + suffix + " " + width + "w"; candidates[index] != want {
			t.Fatalf("candidates[%d] = %q, want %q", index, candidates[index], want)
		}
	}
}

func TestSplitSrcsetHandlesSpecShapes(t *testing.T) {
	for _, test := range []struct {
		name string
		raw  string
		want []string
	}{
		{name: "no space after comma", raw: "small.jpg 1x,large.jpg 2x", want: []string{"small.jpg 1x", "large.jpg 2x"}},
		{name: "bare url", raw: "only.jpg", want: []string{"only.jpg"}},
		{name: "trailing comma url", raw: "first.jpg, second.jpg 2x", want: []string{"first.jpg", "second.jpg 2x"}},
		{name: "comma in url", raw: "a,b/one.jpg 1w, a,b/two.jpg 2w", want: []string{"a,b/one.jpg 1w", "a,b/two.jpg 2w"}},
		{name: "newline separated", raw: "one.jpg 1w,\n\ttwo.jpg 2w", want: []string{"one.jpg 1w", "two.jpg 2w"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := splitSrcset(test.raw)
			if len(got) != len(test.want) {
				t.Fatalf("splitSrcset(%q) = %#v, want %#v", test.raw, got, test.want)
			}
			for index := range got {
				if got[index] != test.want[index] {
					t.Fatalf("splitSrcset(%q)[%d] = %q, want %q", test.raw, index, got[index], test.want[index])
				}
			}
		})
	}
}

func TestSanitizeKeepsSubstackLeadImageSource(t *testing.T) {
	base, _ := url.Parse("https://newsletter.example.com/p/story")
	const prefix = "https://cdn.example.com/image/fetch/$s_!zWz0!,w_"
	const suffix = ",c_limit,f_auto,q_auto:good,fl_progressive:steep/https%3A%2F%2Fassets.example.com%2Fhero.png"
	raw := `<figure><img src="` + prefix + `1456` + suffix + `" srcset="` + prefix + `424` + suffix + ` 424w, ` + prefix + `1456` + suffix + ` 1456w" width="1448" height="1086" alt=""></figure><p>` +
		strings.Repeat("Article prose that carries the extraction. ", 20) + `</p>`
	result, err := FeedContent(raw, base)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(result.HTML, `src="`+prefix+`1456`+suffix+`"`) {
		t.Fatalf("lead image lost its src: %s", result.HTML)
	}
	if strings.Contains(result.HTML, `"fl_progressive:steep/`) {
		t.Fatalf("srcset candidates were shredded on embedded commas: %s", result.HTML)
	}
}
