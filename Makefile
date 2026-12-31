WRANGLER := npx wrangler
CONFIG   := worker/wrangler.jsonc
CRON     := */5 * * * *
SOURCES   = $(shell node -p 'require("./src/data/sources.json").filter(source => source.feedUrl).length')

.PHONY: help install dev local ingest test build

help:
	@echo "make install  install dependencies"
	@echo "make dev      Astro dev server with hot reload (no feed data)"
	@echo "make local    build, then run the Worker locally at http://127.0.0.1:8787"
	@echo "make ingest   with 'make local' running, trigger curated feed checks"
	@echo "make test     run unit tests"
	@echo "Production    GitHub Actions via Full (see deploy/compose/README.md)"

install:
	npm ci

dev:
	npm run dev

build:
	npm run build

local: build
	$(WRANGLER) d1 migrations apply DB --local -c $(CONFIG)
	$(WRANGLER) dev -c $(CONFIG) --local

# Run in a second terminal while `make local` is up.
ingest:
	@set -e; for i in $$(seq "$(SOURCES)"); do \
		curl --fail --silent --show-error --get --data-urlencode "cron=$(CRON)" \
			http://127.0.0.1:8787/cdn-cgi/local/scheduled >/dev/null; \
	done
	@echo "Completed $(SOURCES) scheduled ingest calls. Open http://127.0.0.1:8787"

test:
	npm test
