package identity

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/oauth2"
)

type Auth struct {
	DB    *pgxpool.Pool
	OAuth oauth2.Config
}
type User struct {
	ID   int64  `json:"-"`
	Name string `json:"name"`
}

func (a Auth) Current(c *gin.Context) (User, bool) {
	var u User
	raw, err := c.Cookie("aster_session")
	if a.DB == nil || err != nil || raw == "" {
		return u, false
	}
	hash := sha256.Sum256([]byte(raw))
	err = a.DB.QueryRow(c, "SELECT u.id,u.name FROM identity.sessions s JOIN identity.users u ON u.id=s.user_id WHERE s.token_hash=$1 AND expires_at>now()", hash[:]).Scan(&u.ID, &u.Name)
	return u, err == nil
}

// Match the caller's original account even if another tab replaced the session cookie.
func (a Auth) RequireSameReader(c *gin.Context) {
	u, ok := a.Current(c)
	if !ok {
		c.AbortWithStatus(401)
		return
	}
	if !matches(u, c.GetHeader("X-Aster-Reader")) {
		c.AbortWithStatus(409)
		return
	}
	c.Set("reader", u.ID)
}
func matches(u User, expected string) bool {
	return u.ID > 0 && strconv.FormatInt(u.ID, 10) == expected
}

func cookie(c *gin.Context, name, value string, seconds int) {
	http.SetCookie(c.Writer, &http.Cookie{Name: name, Value: value, Path: "/", MaxAge: seconds, HttpOnly: true, Secure: !strings.HasPrefix(os.Getenv("PUBLIC_URL"), "http://localhost:"), SameSite: http.SameSiteLaxMode})
}
func Register(r *gin.Engine, g *gin.RouterGroup, db *pgxpool.Pool) Auth {
	base := strings.TrimSuffix(os.Getenv("PUBLIC_URL"), "/")
	a := Auth{db, oauth2.Config{ClientID: os.Getenv("GOOGLE_CLIENT_ID"), ClientSecret: os.Getenv("GOOGLE_CLIENT_SECRET"), RedirectURL: base + "/auth/callback", Scopes: []string{"openid", "profile"}, Endpoint: oauth2.Endpoint{AuthURL: "https://accounts.google.com/o/oauth2/v2/auth", TokenURL: "https://oauth2.googleapis.com/token"}}}
	enabled := db != nil && base != "" && a.OAuth.ClientID != "" && a.OAuth.ClientSecret != ""
	g.GET("/auth/session", func(c *gin.Context) {
		u, ok := a.Current(c)
		c.JSON(200, gin.H{"demo": db == nil, "enabled": enabled, "signedIn": ok, "name": u.Name, "reader": strconv.FormatInt(u.ID, 10)})
	})
	if !enabled {
		return a
	}
	g.GET("/auth/google", func(c *gin.Context) {
		state := rand.Text()
		cookie(c, "aster_state", state, 600)
		c.Redirect(302, a.OAuth.AuthCodeURL(state))
	})
	r.GET("/auth/callback", a.callback)
	g.POST("/auth/logout", a.RequireSameReader, func(c *gin.Context) {
		raw, _ := c.Cookie("aster_session")
		hash := sha256.Sum256([]byte(raw))
		if _, err := db.Exec(c, "DELETE FROM identity.sessions WHERE token_hash=$1", hash[:]); err != nil {
			c.Status(503)
			return
		}
		cookie(c, "aster_session", "", -1)
		c.Status(204)
	})
	return a
}
func (a Auth) callback(c *gin.Context) {
	state, _ := c.Cookie("aster_state")
	cookie(c, "aster_state", "", -1)
	if state == "" || subtle.ConstantTimeCompare([]byte(state), []byte(c.Query("state"))) != 1 {
		c.Status(403)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	token, err := a.OAuth.Exchange(ctx, c.Query("code"))
	if err != nil {
		c.Status(401)
		return
	}
	req, _ := http.NewRequestWithContext(ctx, "GET", "https://openidconnect.googleapis.com/v1/userinfo", nil)
	token.SetAuthHeader(req)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		c.Status(502)
		return
	}
	defer res.Body.Close()
	var v struct{ Sub, Name string }
	if res.StatusCode != 200 || json.NewDecoder(res.Body).Decode(&v) != nil || v.Sub == "" {
		c.Status(401)
		return
	}
	value := rand.Text()
	hash := sha256.Sum256([]byte(value))
	_, err = a.DB.Exec(ctx, `WITH u AS (INSERT INTO identity.users(subject,name) VALUES($1,$2) ON CONFLICT(subject) DO UPDATE SET name=excluded.name RETURNING id)
 INSERT INTO identity.sessions(token_hash,user_id,expires_at) SELECT $3,id,now()+interval '30 days' FROM u`, v.Sub, v.Name, hash[:])
	if err != nil {
		c.Status(503)
		return
	}
	cookie(c, "aster_session", value, 30*86400)
	c.Redirect(302, "/")
}
