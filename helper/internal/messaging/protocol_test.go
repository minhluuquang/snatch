package messaging

import (
	"bytes"
	"testing"
)

func TestChannelRoundTrip(t *testing.T) {
	var buf bytes.Buffer
	ch := NewChannel(&buf, &buf)

	in := Response{
		ID:            "req-1",
		Event:         "result",
		OK:            true,
		HelperVersion: "0.1.0",
	}
	if err := ch.Write(in); err != nil {
		t.Fatalf("write failed: %v", err)
	}

	req, err := ch.Read()
	if err != nil {
		t.Fatalf("read failed: %v", err)
	}
	if req.ID != "req-1" {
		t.Fatalf("expected ID req-1, got %q", req.ID)
	}
}
