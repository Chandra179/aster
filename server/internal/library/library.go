package library

import (
	"encoding/json"
	"errors"
	"github.com/Chandra179/aster/server/internal/identity"
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

type document struct {
	Revision int64           `json:"revision"`
	State    json.RawMessage `json:"state"`
}

func Register(g *gin.RouterGroup, a identity.Auth) {
	g.GET("/me/reader", a.RequireSameReader, func(c *gin.Context) {
		id := c.GetInt64("reader")
		var d document
		err := a.DB.QueryRow(c, "SELECT revision,state FROM library.readers WHERE user_id=$1", id).Scan(&d.Revision, &d.State)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			c.Status(503)
			return
		}
		c.JSON(200, d)
	})
	g.PUT("/me/reader", a.RequireSameReader, func(c *gin.Context) {
		id := c.GetInt64("reader")
		var d document
		if c.ShouldBindJSON(&d) != nil || !validState(d.State) || d.Revision < 0 {
			c.Status(400)
			return
		}
		var rev int64
		var err error
		if d.Revision == 0 {
			err = a.DB.QueryRow(c, "INSERT INTO library.readers(user_id,state) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING revision", id, d.State).Scan(&rev)
		} else {
			err = a.DB.QueryRow(c, "UPDATE library.readers SET revision=revision+1,state=$2 WHERE user_id=$1 AND revision=$3 RETURNING revision", id, d.State, d.Revision).Scan(&rev)
		}
		if errors.Is(err, pgx.ErrNoRows) {
			c.Status(409)
			return
		}
		if err != nil {
			c.Status(503)
			return
		}
		c.JSON(200, gin.H{"revision": rev})
	})
}
