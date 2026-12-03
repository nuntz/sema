# Send: the webhook contract

Send posts one Item to the user's Destination: a single `https://` address the user chooses in Settings, under Send to…. Each Send is one signed `POST` with a JSON body. Anyone can build a Destination from this page; Sema says nothing about what a Destination does with an Item. The payload is a public contract: within `version: 1` it only gains optional fields, so a Destination should ignore fields it doesn't know (ADR 0001).

## The request

```http
POST /your/path HTTP/1.1
Content-Type: application/json
User-Agent: Sema-Webhook/1
X-Sema-Event: ping
X-Sema-Delivery: 2b6e0f4a-91c3-4d58-8f17-6a0c3e9d5b24
X-Sema-Timestamp: 1790445851
X-Sema-Signature: v1=98888233c583ef321d19ebfed22cf937d22db18c3492a600e6de401268dbce75

{"version":1,"event":"ping","sent_at":"2026-09-26T18:04:11Z","user_id":"5d0c1e6a-8b2f-4c71-9a3e-2f6b8d4c1a07"}
```

| Header | Value |
|---|---|
| `X-Sema-Event` | `item.send` for a Send, `ping` for Send test. The body's `event` says the same. |
| `X-Sema-Delivery` | An id for this Send. Every retry of a Send carries the same id and the same body, so a Destination can drop one it has already handled. |
| `X-Sema-Timestamp` | When this attempt was signed, in Unix seconds. Each retry is signed again, with a new timestamp. |
| `X-Sema-Signature` | `v1=` followed by the signature, in lowercase hex. |

## The signature

The signature is the HMAC-SHA256, keyed with the Destination's secret, of the timestamp, a dot, and the raw body:

```
v1= + hex( HMAC-SHA256( secret, "<X-Sema-Timestamp>.<raw body>" ) )
```

The secret is the one entered or generated under Send to…. Sema stores it and never shows it again, so copy it when you set it. Saving a new secret takes effect at once, retries included.

### Checking a Send

1. Read the body as raw bytes, before any JSON parsing: a re-encoded body won't match.
2. Compute `hex(HMAC-SHA256(secret, X-Sema-Timestamp + "." + body))` and prefix it with `v1=`.
3. Compare it with `X-Sema-Signature` in constant time. Refuse the request if they differ.
4. Refuse a timestamp more than five minutes from your own clock, so a recorded request can't be replayed later.

The example above is signed with the secret `3f9c2b7e1a4d8c6f0e5b9a2d7c4f1e8b6a3d0c9f2e5b8a1d4c7f0e3b6a9d2c5f`. You can check it from a shell:

```sh
printf '%s' '1790445851.{"version":1,"event":"ping","sent_at":"2026-09-26T18:04:11Z","user_id":"5d0c1e6a-8b2f-4c71-9a3e-2f6b8d4c1a07"}' \
  | openssl dgst -sha256 -hmac '3f9c2b7e1a4d8c6f0e5b9a2d7c4f1e8b6a3d0c9f2e5b8a1d4c7f0e3b6a9d2c5f'
```

In Python:

```python
import hashlib, hmac, time

def is_from_sema(secret: str, headers, body: bytes) -> bool:
    timestamp = headers["X-Sema-Timestamp"]
    if abs(time.time() - int(timestamp)) > 300:
        return False
    digest = hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256)
    return hmac.compare_digest("v1=" + digest.hexdigest(), headers["X-Sema-Signature"])
```

## The payload, `version: 1`

Every body carries:

| Field | Type | Meaning |
|---|---|---|
| `version` | number | Always `1` for this contract. |
| `event` | string | `item.send` or `ping`. |
| `sent_at` | string | When the user Sent, RFC 3339 in UTC. Retries keep it. |
| `user_id` | string | An opaque id for the user, made for their Destination. It never changes while the Destination exists and identifies the user nowhere else. |
| `item` | object | The Item, on `item.send` only. |

A `ping` is what Send test posts: the fields above without `item`.

An `item.send` body:

```json
{
  "version": 1,
  "event": "item.send",
  "sent_at": "2026-09-26T18:04:11Z",
  "user_id": "5d0c1e6a-8b2f-4c71-9a3e-2f6b8d4c1a07",
  "item": {
    "id": "item-1",
    "url": "https://example.com/article",
    "discussion_url": "https://example.com/thread",
    "title": "An article",
    "summary": "Its first lines.",
    "author": "A. Writer",
    "published_at": "2026-09-25T09:00:00Z",
    "feed": { "connector": "rss", "title": "Example", "url": "https://example.com/" },
    "images": [
      { "url": "https://example.com/hero.jpg", "role": "hero" },
      { "url": "https://…", "width": 1600, "height": 900, "role": "copy", "expires_at": "2026-09-26T19:04:11Z" }
    ],
    "kept": true,
    "tags": ["design", "maps"]
  }
}
```

| `item` field | Type | Meaning |
|---|---|---|
| `id` | string | Sema's id for the Item. Sending the same Item again repeats it. |
| `url` | string | The original page: what "open original" opens in Sema. |
| `discussion_url` | string, optional | Where the Item is discussed, when its `url` is the page the discussion links to. |
| `title`, `summary`, `author` | string, optional | As the Feed gave them. |
| `published_at` | string, optional | RFC 3339 in UTC. |
| `feed` | object | The Item's Feed: its `connector` (such as `rss`), and optionally its `title` and `url` (the site, else the feed itself). |
| `images` | array | The lead image, possibly empty. `role: "hero"` is the publisher's own image URL, without dimensions. `role: "copy"`, when present, is Sema's stored copy with its `width` and `height`; its URL stops working at `expires_at`, an hour after the Send, so fetch it straight away. |
| `kept` | boolean | Whether the user Kept the Item. |
| `tags` | array of strings | The Feed's Tags, sorted, possibly empty. |

A body never exceeds 64 KiB. A larger Item has its `title` and `summary` shortened first, then loses, in order, `author`, its `tags`, `discussion_url`, the `feed`'s `title` and `url`, and its `images`.

## Answering

Answer within 10 seconds. Sema reads the status and up to 64 KiB of the answer, and follows no redirects.

- Any `2xx` means the Destination accepted the Send.
- `429`, any `5xx`, no answer within 10 seconds, or a connection that fails is retried: after 5 seconds, 30 seconds and 2 minutes, four attempts in all.
- Any other status, a redirect included, or a certificate Sema can't verify ends the Send without a retry.
- A retry is dropped if, before it runs, the user removes the Destination, changes its address or turns Send off.

Send to… shows the last result, and Send test says what happened in words. Sema Sends only to `https://` addresses without a username or password, and never to an address in a private network. A user can Send 60 times in each clock hour (UTC), Send tests included.
