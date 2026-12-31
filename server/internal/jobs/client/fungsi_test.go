package client

import "testing"

func TestParseRPC(t *testing.T) {
	const value = `{"id":2,"result":{"structuredContent":{"jobs":[]}}}`
	for _, body := range []string{value, "event: message\r\ndata: " + value + "\r\n\r\n"} {
		reply, err := parseRPC([]byte(body), 2)
		if err != nil || string(reply.StructuredContent) != `{"jobs":[]}` {
			t.Fatalf("result %v, error %v", reply, err)
		}
	}
	for _, body := range []string{value, `{"id":1,"result":{"isError":true}}`, `{"id":1,"error":"bad response"}`} {
		if _, err := parseRPC([]byte(body), 1); err == nil {
			t.Fatal("accepted invalid reply")
		}
	}
}
