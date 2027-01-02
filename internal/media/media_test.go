package media

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nuntz/sema/internal/domain"
	"github.com/nuntz/sema/internal/httpx"
	"golang.org/x/image/draw"
	"golang.org/x/net/html"
)

type fakeClient struct {
	response httpx.Response
	headers  http.Header
}

type mappedClient struct{ responses map[string]httpx.Response }

func (c *mappedClient) Get(_ context.Context, rawURL string, _ http.Header) (httpx.Response, error) {
	return c.responses[rawURL], nil
}

func (c *fakeClient) Get(_ context.Context, _ string, headers http.Header) (httpx.Response, error) {
	c.headers = headers.Clone()
	return c.response, nil
}

func TestFetchLeadRequestsAndAcceptsImages(t *testing.T) {
	var body bytes.Buffer
	if err := jpeg.Encode(&body, image.NewRGBA(image.Rect(0, 0, 300, 200)), nil); err != nil {
		t.Fatal(err)
	}
	client := &fakeClient{response: httpx.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{"Content-Type": []string{"image/jpeg"}},
		Body:       body.Bytes(),
	}}

	lead, err := newProcessor(client).FetchLead(context.Background(), []string{"https://example.com/lead.jpg"})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := client.headers.Get("Accept"), "image/webp,image/jpeg,image/png"; got != want {
		t.Fatalf("Accept = %q, want %q", got, want)
	}
	if lead.Width != 300 || lead.Height != 200 {
		t.Fatalf("lead dimensions = %dx%d, want 300x200", lead.Width, lead.Height)
	}
}

func TestFetchBodyImageAcceptsSmallPNGAndReturnsWebP(t *testing.T) {
	var body bytes.Buffer
	if err := png.Encode(&body, image.NewRGBA(image.Rect(0, 0, 120, 80))); err != nil {
		t.Fatal(err)
	}
	client := &fakeClient{response: httpx.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{"Content-Type": []string{"image/png"}},
		Body:       body.Bytes(),
	}}
	sourceURL := "https://example.com/inline.png"

	inline, err := newProcessor(client).FetchBodyImage(context.Background(), sourceURL)
	if err != nil {
		t.Fatal(err)
	}
	if inline.ContentType != "image/webp" || inline.Extension != ".webp" || inline.SourceURL != sourceURL || inline.Width != 120 || inline.Height != 80 {
		t.Fatalf("body image = %#v", inline)
	}
	configuration, format, err := image.DecodeConfig(bytes.NewReader(inline.Bytes))
	if err != nil || format != "webp" || configuration.Width != 120 || configuration.Height != 80 {
		t.Fatalf("encoded body image = %#v, %q, %v", configuration, format, err)
	}
}

func TestFetchBodyImageDownscalesLongerEdgeToSixteenHundredPixels(t *testing.T) {
	var body bytes.Buffer
	if err := jpeg.Encode(&body, image.NewRGBA(image.Rect(0, 0, 3000, 1000)), nil); err != nil {
		t.Fatal(err)
	}
	client := &fakeClient{response: httpx.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{"Content-Type": []string{"image/jpeg"}},
		Body:       body.Bytes(),
	}}

	inline, err := newProcessor(client).FetchBodyImage(context.Background(), "https://example.com/wide.jpg")
	if err != nil {
		t.Fatal(err)
	}
	if inline.Width != 1600 || inline.Height != 533 {
		t.Fatalf("body image dimensions = %dx%d, want 1600x533", inline.Width, inline.Height)
	}
	configuration, format, err := image.DecodeConfig(bytes.NewReader(inline.Bytes))
	if err != nil || format != "webp" || configuration.Width != 1600 || configuration.Height != 533 {
		t.Fatalf("encoded body image = %#v, %q, %v", configuration, format, err)
	}
}

// Publishers send cut-out product shots and screenshots: a picture on a large
// transparent surround. At the encoder's default effort this one took 17 to 26
// times as long as the same picture without transparency, and now takes two to
// three times as long (#244). The bound sits between, so a busy machine doesn't
// decide the result. With GOMAXPROCS=1 the encoder searches another way, fast at
// either effort; the item worker has two.
func TestFetchBodyImageKeepsTransparencyWithoutSlowingDown(t *testing.T) {
	const width, height, maxRatio = 1500, 1000, 7
	opaque := image.NewNRGBA(image.Rect(0, 0, width, height))
	cutOut := image.NewNRGBA(opaque.Bounds())
	for y := range height {
		for x := range width {
			pixel := color.NRGBA{R: uint8(x / 8), G: uint8(x / 6), B: uint8(y / 4), A: 255}
			opaque.SetNRGBA(x, y, pixel)
			// Opaque inside an ellipse, fading to nothing over its edge.
			dx, dy := float64(x-width/2)/(width/2), float64(y-height/2)/(height/2)
			pixel.A = uint8(255 * min(1, max(0, (0.3-dx*dx-dy*dy)*40)))
			cutOut.SetNRGBA(x, y, pixel)
		}
	}
	processor := func(source image.Image) *Processor {
		var body bytes.Buffer
		if err := png.Encode(&body, source); err != nil {
			t.Fatal(err)
		}
		return newProcessor(&fakeClient{response: httpx.Response{
			StatusCode: http.StatusOK, Header: http.Header{"Content-Type": []string{"image/png"}}, Body: body.Bytes(),
		}})
	}
	fetch := func(p *Processor) (Image, time.Duration) {
		started := time.Now()
		stored, err := p.FetchBodyImage(context.Background(), "https://publisher.example/image.png")
		if err != nil {
			t.Fatal(err)
		}
		return stored, time.Since(started)
	}

	opaqueProcessor, cutOutProcessor := processor(opaque), processor(cutOut)
	opaqueTime, cutOutTime := time.Duration(math.MaxInt64), time.Duration(math.MaxInt64)
	var stored Image
	// Take turns, so a spell of load slows both, and compare the fastest of each.
	for range 3 {
		_, elapsed := fetch(opaqueProcessor)
		opaqueTime = min(opaqueTime, elapsed)
		stored, elapsed = fetch(cutOutProcessor)
		cutOutTime = min(cutOutTime, elapsed)
	}
	if cutOutTime > maxRatio*opaqueTime {
		t.Errorf("a transparent surround took %v, over %d times the %v the opaque picture took", cutOutTime, maxRatio, opaqueTime)
	}

	decoded, _, err := image.Decode(bytes.NewReader(stored.Bytes))
	if err != nil {
		t.Fatal(err)
	}
	for y := range height {
		for x := range width {
			_, _, _, alpha := decoded.At(x, y).RGBA()
			if got, want := uint8(alpha>>8), cutOut.NRGBAAt(x, y).A; got != want {
				t.Fatalf("alpha at %d,%d = %d, want %d", x, y, got, want)
			}
		}
	}
}

func TestFetchBodyImageRefusesOtherContent(t *testing.T) {
	webp := imageFixtures(t)["image/webp"]
	tests := []struct {
		name        string
		contentType string
		body        []byte
	}{
		{name: "HTML", contentType: "text/html; charset=utf-8", body: []byte("<html></html>")},
		{name: "WebP bytes declared as HTML", contentType: "text/html", body: webp},
		{name: "WebP bytes with a malformed type", contentType: "image/", body: webp},
		{name: "HTML bytes without a type", contentType: "", body: []byte("<html></html>")},
		{name: "HTML bytes declared as octet-stream", contentType: "application/octet-stream", body: []byte("<html></html>")},
		{name: "GIF bytes declared as octet-stream", contentType: "binary/octet-stream", body: []byte("GIF89a\x01\x00\x01\x00\x00\x00\x00;")},
		{name: "no bytes declared as octet-stream", contentType: "application/octet-stream", body: nil},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			client := &fakeClient{response: httpx.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": []string{test.contentType}},
				Body:       test.body,
			}}
			sourceURL := "https://example.com/not-an-image"

			_, err := newProcessor(client).FetchBodyImage(context.Background(), sourceURL)
			var leadErr *LeadError
			if !errors.As(err, &leadErr) || leadErr.URL != sourceURL || leadErr.ContentType != test.contentType {
				t.Fatalf("error = %#v", err)
			}
			if got, want := leadErr.Err.Error(), "unexpected content type"; got != want {
				t.Fatalf("refusal = %q, want %q", got, want)
			}
		})
	}
}

func TestFetchBodyImageAcceptsDecodableBytesWithAnUninformativeContentType(t *testing.T) {
	// These types say nothing about the body, so the bytes decide (#228).
	headers := map[string]http.Header{
		"missing":                        {},
		"application/octet-stream":       {"Content-Type": []string{"application/octet-stream"}},
		"binary/octet-stream":            {"Content-Type": []string{"binary/octet-stream"}},
		"octet-stream with other casing": {"Content-Type": []string{"Application/Octet-Stream"}},
		"octet-stream with a parameter":  {"Content-Type": []string{"application/octet-stream; charset=binary"}},
	}
	for typeName, header := range headers {
		for format, body := range imageFixtures(t) {
			t.Run(typeName+"/"+format, func(t *testing.T) {
				client := &fakeClient{response: httpx.Response{StatusCode: http.StatusOK, Header: header, Body: body}}

				inline, err := newProcessor(client).FetchBodyImage(context.Background(), "https://example.com/inline.webp")
				if err != nil {
					t.Fatal(err)
				}
				if inline.ContentType != "image/webp" || inline.Width != 1 || inline.Height != 1 {
					t.Fatalf("body image = %#v", inline)
				}
			})
		}
	}
}

func TestAvatarAppliesTheBodyImageContentTypeRule(t *testing.T) {
	webp := imageFixtures(t)["image/webp"]
	fetch := func(contentType string) (Image, error) {
		client := &fakeClient{response: httpx.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": []string{contentType}},
			Body:       webp,
		}}
		return newProcessor(client).Avatar(context.Background(), "https://example.com/avatar.webp")
	}

	avatar, err := fetch("application/octet-stream")
	if err != nil {
		t.Fatal(err)
	}
	if avatar.ContentType != "image/png" || avatar.Width != 96 || avatar.Height != 96 {
		t.Fatalf("avatar = %#v", avatar)
	}
	if _, err := fetch("text/html"); err == nil || !strings.Contains(err.Error(), `unexpected content type "text/html"`) {
		t.Fatalf("error = %v, want the HTML type refused", err)
	}
}

func TestEncodeLeadFitsBothDimensionsAndNeverUpscales(t *testing.T) {
	tests := []struct {
		name          string
		width, height int
		want          [][2]int
	}{
		{name: "landscape", width: 2400, height: 1600, want: [][2]int{{384, 256}, {768, 512}, {1280, 853}}},
		{name: "large landscape", width: 4096, height: 2730, want: [][2]int{{384, 255}, {768, 511}, {1280, 853}}},
		{name: "large portrait", width: 2730, height: 4096, want: [][2]int{{255, 384}, {511, 768}, {853, 1280}}},
		{name: "small source within largest box", width: 1000, height: 600, want: [][2]int{{384, 230}, {768, 460}, {1000, 600}}},
		{name: "portrait", width: 1600, height: 2400, want: [][2]int{{256, 384}, {512, 768}, {853, 1280}}},
		{name: "small source skips larger boxes", width: 500, height: 333, want: [][2]int{{384, 255}, {500, 333}}},
		{name: "source within smallest box", width: 300, height: 200, want: [][2]int{{300, 200}}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			lead, err := EncodeLead(image.NewRGBA(image.Rect(0, 0, test.width, test.height)))
			if err != nil {
				t.Fatal(err)
			}
			if len(lead.Variants) != len(test.want) {
				t.Fatalf("variants = %#v, want dimensions %#v", lead.Variants, test.want)
			}
			for index, want := range test.want {
				variant := lead.Variants[index]
				if variant.Width != want[0] || variant.Height != want[1] {
					t.Errorf("variant %d = %dx%d, want %dx%d", index, variant.Width, variant.Height, want[0], want[1])
				}
				configuration, format, err := image.DecodeConfig(bytes.NewReader(variant.Bytes))
				if err != nil || format != "jpeg" || configuration.Width != want[0] || configuration.Height != want[1] {
					t.Errorf("encoded variant %d = %#v, %q, %v", index, configuration, format, err)
				}
			}
			largest := test.want[len(test.want)-1]
			if lead.Width != largest[0] || lead.Height != largest[1] || lead.Width > 1280 || lead.Height > 1280 {
				t.Errorf("largest = %dx%d, want %dx%d within cap", lead.Width, lead.Height, largest[0], largest[1])
			}
		})
	}
}

func TestEncodeLeadSmallSourceKeepsDirectResize(t *testing.T) {
	source := image.NewRGBA(image.Rect(0, 0, 1000, 600))
	for y := 0; y < 600; y++ {
		for x := 0; x < 1000; x++ {
			source.SetRGBA(x, y, color.RGBA{R: uint8(x), G: uint8(y), B: uint8(x + y), A: 255})
		}
	}
	lead, err := EncodeLead(source)
	if err != nil {
		t.Fatal(err)
	}
	want := [][2]int{{384, 230}, {768, 460}, {1000, 600}}
	if len(lead.Variants) != len(want) {
		t.Fatalf("variant count = %d, want %d", len(lead.Variants), len(want))
	}
	for i, size := range want {
		var candidate image.Image = source
		if i < 2 {
			target := image.NewRGBA(image.Rect(0, 0, size[0], size[1]))
			draw.CatmullRom.Scale(target, target.Bounds(), source, source.Bounds(), draw.Over, nil)
			candidate = target
		}
		quality := 85
		if i == 0 {
			quality = 80
		}
		var expected bytes.Buffer
		if err := jpeg.Encode(&expected, candidate, &jpeg.Options{Quality: quality}); err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(lead.Variants[i].Bytes, expected.Bytes()) {
			t.Errorf("variant %d differs from direct encoding without pre-shrink", i)
		}
	}
}

// imageFixtures returns a 1x1 image in each format the decoder accepts, keyed
// by media type.
func imageFixtures(t *testing.T) map[string][]byte {
	t.Helper()
	source := image.NewRGBA(image.Rect(0, 0, 1, 1))
	var jpegBody, pngBody bytes.Buffer
	if err := jpeg.Encode(&jpegBody, source, nil); err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(&pngBody, source); err != nil {
		t.Fatal(err)
	}
	webpBody, err := base64.StdEncoding.DecodeString("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAgA0JaQAA3AA/vuUAAA=")
	if err != nil {
		t.Fatal(err)
	}

	return map[string][]byte{
		"image/jpeg": jpegBody.Bytes(),
		"image/png":  pngBody.Bytes(),
		"image/webp": webpBody,
	}
}

func TestAdvertisedImageFormatsAreDecodable(t *testing.T) {
	fixtures := imageFixtures(t)
	for _, mediaType := range strings.Split(imageAccept, ",") {
		body, ok := fixtures[mediaType]
		if !ok {
			t.Errorf("advertised image format %q has no decoder fixture", mediaType)
			continue
		}
		if _, _, err := image.DecodeConfig(bytes.NewReader(body)); err != nil {
			t.Errorf("advertised image format %q is not decodable: %v", mediaType, err)
		}
		delete(fixtures, mediaType)
	}
	for mediaType := range fixtures {
		t.Errorf("decoder fixture %q is not advertised", mediaType)
	}
}

func TestFetchLeadRejectsNonImageContentType(t *testing.T) {
	client := &fakeClient{response: httpx.Response{
		StatusCode: http.StatusOK,
		Header:     http.Header{"Content-Type": []string{"text/html; charset=utf-8"}},
		Body:       []byte("<html></html>"),
	}}

	_, err := newProcessor(client).FetchLead(context.Background(), []string{"https://example.com/lead.jpg"})
	var leadErr *LeadError
	if !errors.As(err, &leadErr) {
		t.Fatalf("error = %v, want *LeadError", err)
	}
	if leadErr.URL != "https://example.com/lead.jpg" {
		t.Fatalf("URL = %q", leadErr.URL)
	}
	if leadErr.ContentType != "text/html; charset=utf-8" {
		t.Fatalf("ContentType = %q", leadErr.ContentType)
	}
}

func TestCandidatesFallsBackToFeedContentImage(t *testing.T) {
	pageURL, _ := url.Parse("https://www.reddit.com/comments/one")
	feedURL, _ := url.Parse("https://www.reddit.com/")
	pageHTML := []byte(`<html><head><meta property="og:image" content="https://cdn.example.com/page.jpg"></head></html>`)
	feedHTML := []byte(`<table><tr><td><img src="/preview.jpeg?width=640"></td></tr></table>`)

	candidates := Candidates(nil, pageHTML, nil, feedHTML, "", pageURL, feedURL)
	want := []string{"https://cdn.example.com/page.jpg", "https://www.reddit.com/preview.jpeg?width=640"}
	if !slices.Equal(candidates, want) {
		t.Fatalf("candidates = %#v, want %#v", candidates, want)
	}
}

func TestCandidatesPreservesPriorityAndBodyImageOrder(t *testing.T) {
	pageURL, _ := url.Parse("https://example.com/posts/story")
	feedURL, _ := url.Parse("https://feeds.example.com/feed")
	got := Candidates(
		[]domain.Enclosure{{URL: "/enclosure.jpg", Type: "image/jpeg"}},
		[]byte(`<meta property="og:image" content="/og.jpg"><meta name="twitter:image" content="/twitter.jpg">`),
		[]byte(`<img><img src="/lead.jpg"><p><img src="first.jpg"></p><img src="second.jpg"><img src="first.jpg">`),
		[]byte(`<img src="first.jpg"><img src="second.jpg">`),
		"/lead.jpg", pageURL, feedURL,
	)
	want := []string{
		"https://example.com/enclosure.jpg",
		"https://example.com/og.jpg",
		"https://example.com/twitter.jpg",
		"https://example.com/lead.jpg",
		"https://example.com/posts/first.jpg",
		"https://example.com/posts/second.jpg",
		"https://feeds.example.com/first.jpg",
		"https://feeds.example.com/second.jpg",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("candidates = %#v, want %#v", got, want)
	}
}

type imageClientFunc func(context.Context, string, http.Header) (httpx.Response, error)

func (f imageClientFunc) Get(ctx context.Context, rawURL string, headers http.Header) (httpx.Response, error) {
	return f(ctx, rawURL, headers)
}

func TestFetchLeadFallsBackToLaterArticleImages(t *testing.T) {
	var body bytes.Buffer
	if err := jpeg.Encode(&body, image.NewRGBA(image.Rect(0, 0, 300, 200)), nil); err != nil {
		t.Fatal(err)
	}
	valid := httpx.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": []string{"image/jpeg"}}, Body: body.Bytes()}
	pageURL, _ := url.Parse("https://example.com/story")
	candidates := Candidates(nil, nil, []byte(`<img src="/first.jpg"><img src="/second.jpg"><img src="/third.jpg">`), nil, "", pageURL, pageURL)
	for _, test := range []struct {
		name     string
		response httpx.Response
		err      error
	}{
		{name: "byte limit", err: errors.New("response exceeds 33554432 bytes")},
		{name: "timeout", err: context.DeadlineExceeded},
		{name: "non-2xx", response: httpx.Response{StatusCode: http.StatusNotFound}},
		{name: "content type", response: httpx.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": []string{"text/html"}}}},
		{name: "decode", response: httpx.Response{StatusCode: http.StatusOK, Header: valid.Header, Body: []byte("invalid image")}},
	} {
		t.Run(test.name, func(t *testing.T) {
			var requested []string
			client := imageClientFunc(func(ctx context.Context, rawURL string, _ http.Header) (httpx.Response, error) {
				deadline, ok := ctx.Deadline()
				if !ok || time.Until(deadline) <= 0 || time.Until(deadline) > 10*time.Second {
					t.Fatal("candidate has no independent 10s deadline")
				}
				requested = append(requested, rawURL)
				if rawURL == "https://example.com/second.jpg" {
					return valid, nil
				}
				return test.response, test.err
			})
			p := newProcessor(client)
			lead, err := p.FetchLead(context.Background(), candidates)
			if err != nil || lead.SourceURL != "https://example.com/second.jpg" {
				t.Fatalf("lead source = %q, error = %v", lead.SourceURL, err)
			}
			if !slices.Equal(requested, candidates[:2]) {
				t.Fatalf("requests = %v, want %v", requested, candidates[:2])
			}

			_, err = p.FetchLead(context.Background(), []string{candidates[0], candidates[2]})
			var leadErr *LeadError
			if !errors.As(err, &leadErr) || leadErr.URL != candidates[2] || leadErr.ContentType != test.response.Header.Get("Content-Type") {
				t.Fatalf("final error = %v, want last candidate's LeadError", err)
			}
			if test.err != nil && !errors.Is(err, test.err) {
				t.Fatalf("final error = %v, want wrapped %v", err, test.err)
			}
		})
	}
}

func TestCandidatesSkipsPageWalkWhenParsingFails(t *testing.T) {
	pageURL, _ := url.Parse("https://example.com/story")
	feedURL, _ := url.Parse("https://example.com/")
	parseErr := errors.New("parse failed")

	candidates := candidates(nil, []byte("unparseable"), nil, []byte(`<img src="/feed.jpg">`), "", pageURL, feedURL, func(io.Reader) (*html.Node, error) {
		return nil, parseErr
	})

	want := []string{"https://example.com/feed.jpg"}
	if !slices.Equal(candidates, want) {
		t.Fatalf("candidates = %#v, want %#v", candidates, want)
	}
}

func TestFetchVideoLeadFallsBackAndCropsFourByThreeThumbnail(t *testing.T) {
	var body bytes.Buffer
	if err := jpeg.Encode(&body, image.NewRGBA(image.Rect(0, 0, 480, 360)), nil); err != nil {
		t.Fatal(err)
	}
	maxres := "https://i.ytimg.com/vi/video/maxresdefault.jpg"
	hq := "https://i.ytimg.com/vi/video/hqdefault.jpg"
	client := &mappedClient{responses: map[string]httpx.Response{
		maxres: {StatusCode: http.StatusNotFound, Header: http.Header{"Content-Type": []string{"text/html"}}},
		hq:     {StatusCode: http.StatusOK, Header: http.Header{"Content-Type": []string{"image/jpeg"}}, Body: body.Bytes()},
	}}
	lead, err := newProcessor(client).FetchVideoLead(context.Background(), []string{maxres, hq})
	if err != nil {
		t.Fatal(err)
	}
	if lead.SourceURL != hq || lead.Width != 480 || lead.Height != 270 {
		t.Fatalf("lead = %#v", lead)
	}
}

func TestAvatarIsCentreCroppedToNinetySixPixels(t *testing.T) {
	var body bytes.Buffer
	if err := png.Encode(&body, image.NewRGBA(image.Rect(0, 0, 200, 100))); err != nil {
		t.Fatal(err)
	}
	client := &fakeClient{response: httpx.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": []string{"image/png"}}, Body: body.Bytes()}}
	avatar, err := newProcessor(client).Avatar(context.Background(), "https://example.com/avatar.png")
	if err != nil {
		t.Fatal(err)
	}
	if avatar.Width != 96 || avatar.Height != 96 || avatar.ContentType != "image/png" {
		t.Fatalf("avatar = %#v", avatar)
	}
}

type deadlineClient struct{ t *testing.T }

func (c deadlineClient) Get(ctx context.Context, _ string, _ http.Header) (httpx.Response, error) {
	deadline, ok := ctx.Deadline()
	if !ok || time.Until(deadline) > 10*time.Second {
		c.t.Fatal("media download has no short deadline")
	}
	return httpx.Response{}, context.DeadlineExceeded
}

// probe is an image format whose decodes and pixel reads report when another
// probe image was decoded in between, so an overlap anywhere from the start of
// a decode to the end of its re-encode is seen.
var probe struct {
	current, decodes, pixels, overlaps atomic.Int64
	// decoding, when set, runs inside each decode.
	decoding func()
}

const probeMagic = "SEMAPROBE"

type probeImage struct {
	*image.RGBA
	id int64
}

func (p probeImage) At(x, y int) color.Color {
	probe.pixels.Add(1)
	if x == 0 && y == 0 {
		time.Sleep(2 * time.Millisecond) // Leave another decode time to start.
	}
	if probe.current.Load() != p.id {
		probe.overlaps.Add(1)
	}
	return p.RGBA.At(x, y)
}

func init() {
	image.RegisterFormat("probe", probeMagic, func(io.Reader) (image.Image, error) {
		id := probe.decodes.Add(1)
		probe.current.Store(id)
		if probe.decoding != nil {
			probe.decoding()
		}
		if probe.current.Load() != id {
			probe.overlaps.Add(1)
		}
		return probeImage{image.NewRGBA(image.Rect(0, 0, 16, 16)), id}, nil
	}, func(io.Reader) (image.Config, error) {
		return image.Config{ColorModel: color.RGBAModel, Width: 16, Height: 16}, nil
	})
}

func resetProbe(t *testing.T, decoding func()) {
	reset := func(decoding func()) {
		for _, counter := range []*atomic.Int64{&probe.current, &probe.decodes, &probe.pixels, &probe.overlaps} {
			counter.Store(0)
		}
		probe.decoding = decoding
	}
	reset(decoding)
	t.Cleanup(func() { reset(nil) })
}

// probeClient answers with a probe image once every expected download has
// started.
type probeClient struct{ started *sync.WaitGroup }

func (c probeClient) Get(context.Context, string, http.Header) (httpx.Response, error) {
	c.started.Done()
	c.started.Wait()
	return httpx.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": []string{"image/x-probe"}}, Body: []byte(probeMagic)}, nil
}

func TestFetchBodyImageDownloadsTogetherButDecodesAndEncodesOneAtATime(t *testing.T) {
	const images = 8
	resetProbe(t, func() { time.Sleep(2 * time.Millisecond) })
	var started, group sync.WaitGroup
	started.Add(images) // Each download waits for the others to start.
	p := newProcessor(probeClient{&started})
	for range images {
		group.Go(func() {
			if _, err := p.FetchBodyImage(context.Background(), "https://publisher.example/image"); err != nil {
				t.Error(err)
			}
		})
	}
	group.Wait()
	if decodes, pixels := probe.decodes.Load(), probe.pixels.Load(); decodes != images || pixels == 0 {
		t.Fatalf("probe saw %d decodes and %d pixel reads, want %d decodes and some reads", decodes, pixels, images)
	}
	if overlaps := probe.overlaps.Load(); overlaps != 0 {
		t.Fatalf("another image was decoded during a decode or re-encode, seen %d times", overlaps)
	}
}

func TestFetchBodyImageStopsWaitingToDecodeWhenItsContextEnds(t *testing.T) {
	decoding, release := make(chan struct{}), make(chan struct{})
	resetProbe(t, func() {
		if probe.decodes.Load() == 1 {
			close(decoding)
			<-release
		}
	})
	var started, group sync.WaitGroup
	started.Add(2)
	p := newProcessor(probeClient{&started})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	errs := make(chan error, 2)
	for range 2 {
		group.Go(func() {
			_, err := p.FetchBodyImage(ctx, "https://publisher.example/image")
			errs <- err
		})
	}
	<-decoding // One image is decoding, so the other can only wait its turn.
	cancel()
	select {
	case err := <-errs:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("waiting image error = %v, want canceled", err)
		}
	case <-time.After(5 * time.Second):
		t.Error("the waiting image outlasted its context")
	}
	close(release)
	group.Wait()
	if decodes := probe.decodes.Load(); decodes != 1 {
		t.Fatalf("decoded %d images, want only the one that had its turn", decodes)
	}
}

func TestMediaDownloadDeadline(t *testing.T) {
	p := newProcessor(deadlineClient{t})
	if _, err := p.FetchLead(context.Background(), []string{"https://slow.example/image.jpg"}); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("lead timeout = %v", err)
	}
	if _, err := p.FetchBodyImage(context.Background(), "https://slow.example/image.jpg"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("body timeout = %v", err)
	}
}

func TestImageExtensionRejectsMalformedURL(t *testing.T) {
	if imageExtension("http://example.com/a%zz.jpg") {
		t.Fatal("malformed URL accepted")
	}
}
