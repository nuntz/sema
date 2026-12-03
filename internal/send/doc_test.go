package send

import (
	"os"
	"regexp"
	"strconv"
	"testing"
	"time"
)

// docs/send.md is how a Destination learns to check a Send, so its worked
// example must be a ping Sema would really send, signed as Sema signs it.
func TestSendDocWorkedExampleIsARealSignedPing(t *testing.T) {
	doc, err := os.ReadFile("../../docs/send.md")
	if err != nil {
		t.Fatal(err)
	}
	find := func(pattern string) string {
		t.Helper()
		match := regexp.MustCompile(pattern).FindSubmatch(doc)
		if match == nil {
			t.Fatalf("docs/send.md has no match for %s", pattern)
		}
		return string(match[1])
	}
	secret := find("secret `([^`]+)`")
	timestamp, err := strconv.ParseInt(find(`X-Sema-Timestamp: (\d+)`), 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	body := find("(?m)^(\\{\"version\":1,.*\\})$")
	signature := find(`X-Sema-Signature: (v1=[0-9a-f]+)`)

	ping, err := PingPayload(find(`"user_id":"([^"]+)"`), time.Unix(timestamp, 0))
	if err != nil {
		t.Fatal(err)
	}
	if body != string(ping) {
		t.Errorf("example body = %s, want a real ping: %s", body, ping)
	}
	if want := Sign(secret, timestamp, []byte(body)); signature != want {
		t.Errorf("example signature = %s, want %s", signature, want)
	}
}
