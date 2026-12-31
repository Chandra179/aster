package aggregator

import "testing"

func TestIndonesia(t *testing.T) {
	if _, ok := normalizeRecord("jsearch", "", record{"job_country": "US", "job_id": "one", "job_title": "Engineer", "job_apply_link": "https://example.org"}, nil); ok {
		t.Fatal("wrong country")
	}
	for source, data := range map[string]record{
		"jsearch":   {"job_country": "id", "job_id": "one", "job_title": "Engineer", "job_is_remote": true, "job_google_link": "https://example.org"},
		"fungsi-id": {"slug": "two", "title": "Engineer", "url": "https://example.org", "remote": true},
	} {
		j, ok := normalizeRecord(source, "", data, nil)
		if !ok || j.Location != "Indonesia" || j.WorkplaceType != "remote" {
			t.Fatalf("bad record for %s: %+v", source, j)
		}
	}
}
