package processor

import (
	"slices"
	"strings"
	"testing"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
)

func TestProcess(t *testing.T) {
	result := Process(aggregator.Job{
		Description: "Fallback text includes Kafka.",
		DescriptionSections: `<h2>Responsibilities</h2>
<ul><li>Design APIs backed by PostgreSQL.</li><li>Build and maintain backend services.</li></ul>
<h2>Minimum requirements</h2><p>Experience with Postgres and Python. Mentor engineers during the interview.</p>
<script>Java</script>`,
	})
	if !result.HasDescription || !result.HasResponsibilityCandidates ||
		!slices.Equal(result.Skills, []string{"postgresql", "python"}) {
		t.Fatalf("unexpected posting signals: %+v", result)
	}
	if len(result.Responsibilities) != 1 ||
		!strings.HasPrefix(result.Responsibilities["build-and-operate-services"], "Design APIs") {
		t.Fatalf("unexpected responsibilities: %+v", result.Responsibilities)
	}

	withoutHeading := Process(aggregator.Job{
		Description: "We're a team that builds APIs. You’ll mentor engineers and collaborate with designers.",
	})
	if len(withoutHeading.Responsibilities) != 2 ||
		withoutHeading.Responsibilities["mentor-and-lead-engineers"] == "" ||
		withoutHeading.Responsibilities["collaborate-across-teams"] == "" {
		t.Fatalf("expected two themes from the role action: %+v", withoutHeading)
	}
}

func TestBackgroundAndNormalizedThemes(t *testing.T) {
	minimum := 36
	result := Process(aggregator.Job{
		Experience:  &aggregator.Experience{MinimumRequiredMonths: &minimum},
		Description: "Your impact\nReview pull requests. Perform code reviews. Create RESTful endpoints.\nRequirements\nBachelor’s degree. Experience with PGSQL and Postgres.\nPreferred\nMaster's degree. React JS.",
	})
	if len(result.Responsibilities) != 2 || result.Responsibilities["code-review"] != "Review pull requests." ||
		result.Responsibilities["build-and-operate-services"] == "" || !slices.Equal(result.Skills, []string{"postgresql", "react"}) ||
		len(result.RequiredEducation) != 1 || result.RequiredEducation["bachelor"] == "" || result.PreferredEducation["master"] == "" ||
		result.Experience["three"] == "" {
		t.Fatalf("unexpected signals: %+v", result)
	}
}
