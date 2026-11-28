package core

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"store/utils"

	"github.com/gin-gonic/gin"
)

func TestIndexLineEncryptionRoundTrip(t *testing.T) {
	idx := Index{
		ID:     "netease_image_avatar_1",
		Mime:   "image/webp",
		Size:   128,
		Key:    "chunk-key",
		Chunks: []string{"chunk-a", "chunk-b"},
	}

	line, err := marshalIndexLine("index-key", idx)
	if err != nil {
		t.Fatalf("marshal encrypted index line: %v", err)
	}

	raw := string(line)
	if !strings.HasPrefix(raw, encryptedIndexPrefix) {
		t.Fatalf("expected encrypted index prefix, got %q", raw)
	}
	if strings.Contains(raw, idx.ID) {
		t.Fatalf("encrypted index line leaked raw id: %q", raw)
	}

	got, ok := parseIndexLine("index-key", raw)
	if !ok {
		t.Fatal("failed to parse encrypted index line")
	}
	if got.ID != idx.ID || got.Mime != idx.Mime || got.Size != idx.Size || got.Key != idx.Key {
		t.Fatalf("unexpected decrypted index: %#v", got)
	}
}

func TestIndexLinePlaintextCompatibility(t *testing.T) {
	idx := Index{
		ID:   "legacy-index",
		Mime: "application/json",
		Size: 64,
	}
	line, err := json.Marshal(idx)
	if err != nil {
		t.Fatalf("marshal plaintext index line: %v", err)
	}

	got, ok := parseIndexLine("index-key", string(line))
	if !ok {
		t.Fatal("failed to parse legacy plaintext index line")
	}
	if got.ID != idx.ID || got.Mime != idx.Mime || got.Size != idx.Size {
		t.Fatalf("unexpected plaintext index: %#v", got)
	}
}

func TestIndexServesRangesAcrossEncryptedChunks(t *testing.T) {
	payload := []byte("0123456789abcdefghijklmnopqrstuv")
	dir := t.TempDir()
	key, chunks, err := utils.SplitChunk(bytes.NewReader(payload), int64(len(payload)), 4, dir)
	if err != nil {
		t.Fatal(err)
	}
	idx := Index{ID: "audio", Mime: "audio/mpeg", Size: int64(len(payload)), Key: key, Chunks: chunks, ETag: `"test-audio"`}
	for _, tc := range []struct {
		name, byteRange, ifRange, contentRange, body string
		status                                       int
	}{
		{"full", "", "", "", string(payload), 200},
		{"cross-chunk", "bytes=5-19", `"test-audio"`, "bytes 5-19/32", string(payload[5:20]), 206},
		{"suffix", "bytes=-5", "", "bytes 27-31/32", string(payload[27:]), 206},
		{"if-range-miss", "bytes=8-9", `"old-audio"`, "", string(payload), 200},
		{"unsatisfiable", "bytes=100-", "", "bytes */32", "", 416},
	} {
		t.Run(tc.name, func(t *testing.T) {
			response := httptest.NewRecorder()
			ctx, _ := gin.CreateTestContext(response)
			ctx.Request = httptest.NewRequest(http.MethodGet, "/api/read", nil)
			ctx.Request.Header.Set("Range", tc.byteRange)
			ctx.Request.Header.Set("If-Range", tc.ifRange)
			if err := idx.MergeChunk(ctx, dir); err != nil {
				t.Fatal(err)
			}
			result := response.Result()
			if result.StatusCode != tc.status || result.Header.Get("Content-Range") != tc.contentRange {
				t.Fatalf("status = %d, Content-Range = %q", result.StatusCode, result.Header.Get("Content-Range"))
			}
			if tc.status != 416 && response.Body.String() != tc.body {
				t.Fatalf("unexpected bytes: got %q, want %q", response.Body.String(), tc.body)
			}
		})
	}
}
