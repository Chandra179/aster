.PHONY: demo api scheduler migrate web test lint build verify

demo: web
	ASTER_DEMO=1 go run ./server/cmd/api

api:
	go run ./server/cmd/api

scheduler:
	go run ./server/cmd/scheduler

migrate:
	go run ./server/cmd/migrate

web:
	npm --prefix web run build

test:
	go test ./server/...
	npm --prefix web test

lint:
	go vet ./server/...
	npm --prefix web run lint

build: web
	go build ./server/cmd/...

verify: test lint build
