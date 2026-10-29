WRANGLER := npx wrangler
CONFIG   := worker/wrangler.jsonc
CRON     := */5+*+*+*+*
SOURCES  := $(shell grep -c '"name"' src/data/sources.json)

.PHONY: help install dev local ingest test build deploy

help:
	@echo "make install  install dependencies"
	@echo "make dev      Astro dev server with hot reload (no feed data)"
	@echo "make local    build, then run the Worker locally at http://127.0.0.1:8787"
	@echo "make ingest   with 'make local' running, fetch every source once"
	@echo "make test     run unit tests"
	@echo "make deploy   test, build, apply database migrations and deploy"

install:
	npm install

dev:
	npm run dev

build:
	npm run build

local: build
	$(WRANGLER) dev -c $(CONFIG) --local

# Run in a second terminal while `make local` is up.
ingest:
	@for i in $$(seq $(SOURCES)); do \
		curl -s "http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=$(CRON)" >/dev/null; \
	done
	@echo "Ingested $(SOURCES) sources. Open http://127.0.0.1:8787"

test:
	npm test

deploy: test build
	$(WRANGLER) d1 migrations apply engineering-blog --remote -c $(CONFIG)
	$(WRANGLER) deploy -c $(CONFIG)
