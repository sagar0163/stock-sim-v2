.PHONY: install dev build docker-up docker-down clean test backup restore

# Install dependencies
install:
	cd backend && npm install

# Run development server
dev:
	cd backend && npm run dev

# Build Docker image
build:
	docker compose build

# Start Docker services
docker-up:
	docker compose up -d

# Stop Docker services
docker-down:
	docker compose down

# View logs
logs:
	docker compose logs -f

# Clean up
clean:
	rm -rf backend/node_modules
	docker compose down

# Run tests
test:
	docker compose up -d --wait postgres
	cd backend && npm test

# Save the database to backups/. Copy the files to another disk as well.
backup:
	mkdir -p backups && chmod 700 backups
	f=backups/stocksim-$$(date +%Y%m%d-%H%M%S).dump; docker compose exec -T postgres pg_dump -U stocksim -Fc stocksim > $$f.part && mv $$f.part $$f

# Replace the database with a backup: make restore FILE=backups/stocksim-....dump
restore:
	test -f "$(FILE)"
	docker compose stop backend
	docker compose exec -T postgres pg_restore -U stocksim -d stocksim --clean --if-exists --single-transaction < "$(FILE)"
	docker compose start backend
