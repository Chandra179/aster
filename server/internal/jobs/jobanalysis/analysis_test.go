package jobanalysis

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

func TestExtract(t *testing.T) {
	data, err := os.ReadFile("examples.json")
	if err != nil {
		t.Fatal(err)
	}
	var examples []struct {
		Name string
		Text string
		Analysis
	}
	if err := json.Unmarshal(data, &examples); err != nil {
		t.Fatal(err)
	}
	for _, example := range examples {
		t.Run(example.Name, func(t *testing.T) {
			want := example.Analysis
			want.Version = rules.Version
			if got := Extract(example.Text); !reflect.DeepEqual(want, got) {
				t.Fatalf("wanted %+v, got %+v", want, got)
			}
		})
	}
}
