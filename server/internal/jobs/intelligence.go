package jobs

import (
	"context"
	"encoding/json"
	"time"

	"github.com/Chandra179/aster/server/internal/jobs/aggregator"
	"github.com/Chandra179/aster/server/internal/jobs/processor"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

type observations struct {
	Description bool              `json:"has_description"`
	Candidates  bool              `json:"has_responsibility_candidates"`
	Duties      map[string]string `json:"responsibilities,omitempty"`
}
type evidence struct {
	Role        string       `json:"role"`
	Day         string       `json:"day"`
	Title       string       `json:"title"`
	Company     string       `json:"company"`
	Skills      []string     `json:"skills"`
	Observation observations `json:"observation"`
	Qualified   bool         `json:"qualified"`
}

func observe(j aggregator.Job) *evidence {
	role := processor.RoleName(j.Title)
	if j.PublishedAt == nil || role == "" {
		return nil
	}
	signal := processor.Process(j)
	skills := processor.RoleSkills(j)
	qualified := j.Analysis != nil && len(j.Analysis.RequiredQualifications)+len(j.Analysis.PreferredQualifications) > 0
	return &evidence{role, j.PublishedAt.UTC().Format(time.DateOnly), j.Title, j.Company, skills, observations{signal.HasDescription, signal.HasResponsibilityCandidates, signal.Responsibilities}, qualified}
}

func (d *dependencies) intelligence(c *gin.Context) {
	var input struct {
		Role  string `form:"role" binding:"required,max=100"`
		Weeks int    `form:"weeks" binding:"oneof=4 8 12"`
	}
	if c.ShouldBindQuery(&input) != nil {
		c.JSON(400, gin.H{"error": "Choose a role and 4, 8 or 12 weeks."})
		return
	}
	end := time.Now().UTC().Truncate(24 * time.Hour)
	start := end.AddDate(0, 0, -14*input.Weeks)
	if d.db == nil {
		rows := []*evidence{}
		for _, j := range demo().Jobs {
			if e := observe(j); e != nil && e.Role == input.Role {
				rows = append(rows, e)
			}
		}
		c.JSON(200, gin.H{"rows": rows, "now": end.UnixMilli()})
		return
	}
	rows, err := d.db.Query(c.Request.Context(), "SELECT evidence FROM jobs.role_evidence WHERE role=$1 AND day >= $2 AND day < $3 ORDER BY day DESC", input.Role, start, end)
	if err != nil {
		c.Status(503)
		return
	}
	results, err := pgx.CollectRows(rows, pgx.RowTo[json.RawMessage])
	if results == nil {
		results = []json.RawMessage{}
	}
	if err != nil {
		c.Status(503)
		return
	}
	c.JSON(200, gin.H{"rows": results, "now": end.UnixMilli()})
}

func updateEvidence(ctx context.Context, tx pgx.Tx, docs []aggregator.Job) error {
	changes := map[string]*evidence{}
	for _, j := range docs {
		changes[j.ID] = observe(j)
	}
	_, err := tx.Exec(ctx, `WITH incoming AS (
 SELECT key id,value doc FROM jsonb_each($1::jsonb)
 ), saved AS (
 INSERT INTO jobs.role_evidence(id,role,day,evidence)
 SELECT id,doc->>'role',(doc->>'day')::date,doc FROM incoming WHERE doc<>'null'::jsonb
 ON CONFLICT(id) DO UPDATE SET role=excluded.role,day=excluded.day,evidence=excluded.evidence
 WHERE jobs.role_evidence.evidence<>excluded.evidence
 )
 DELETE FROM jobs.role_evidence e USING incoming i WHERE e.id=i.id AND i.doc='null'::jsonb`, changes)
	return err
}
