package store

import (
	"fmt"
	"path"
	"strings"
	"time"
)

func BodyKey(userID, itemID string) string {
	return fmt.Sprintf("bodies/%s/%s.html", userID, itemID)
}

func MediaKey(userID, itemID, extension string) string {
	return fmt.Sprintf("media/%s/%s/lead%s", userID, itemID, extension)
}

func MediaVariantKey(mediaKey string, width int) string {
	extension := path.Ext(mediaKey)
	return fmt.Sprintf("%s-%d%s", strings.TrimSuffix(mediaKey, extension), width, extension)
}

func EmbedMediaKey(userID, itemID string, index int) string {
	return fmt.Sprintf("media/%s/%s/embed-%d.webp", userID, itemID, index)
}

func BodyImageKey(userID, itemID string, index int) string {
	return fmt.Sprintf("media/%s/%s/body-%d.webp", userID, itemID, index)
}

func FaviconKey(feedID string) string {
	return fmt.Sprintf("favicons/%s.png", feedID)
}

func ArchiveBodyKey(userID, itemID string) string {
	return fmt.Sprintf("archive/%s/%s/body.html", userID, itemID)
}

// VerdictKey keys an Item's record in the Verdict log (ADR 0011). It ends in
// .json because the site answers a path without a file extension with the app's
// page, which would hide whether the record can be reached.
func VerdictKey(userID, itemID string, arrived time.Time) string {
	return fmt.Sprintf("verdicts/%s/%s/%s.json", userID, arrived.UTC().Format(time.DateOnly), itemID)
}

func ArchiveMediaKey(userID, itemID string) string {
	return fmt.Sprintf("archive/%s/%s/lead.webp", userID, itemID)
}
