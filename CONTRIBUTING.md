# Contributing to Stock Simulation Game

Thank you for your interest in contributing!

## How to Contribute

### Reporting Bugs
1. Check if the bug is already reported
2. Create an issue with clear steps to reproduce
3. Include your environment details

### Suggesting Features
1. Open an issue with "Feature Request" label
2. Describe the feature in detail
3. Explain why it would be useful

### Pull Requests
1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Make your changes
4. Add tests if applicable
5. Commit with clear messages
6. Push to your fork
7. Submit a Pull Request

### Development Setup

```bash
# Clone
git clone https://github.com/sagar0163/stock-sim-v2.git
cd stock-sim-v2

# Install
cd backend
npm install

# Database for development and tests (needs a replica set)
docker compose up -d --wait mongodb

# Run, then open http://localhost:3000
cp .env.example .env   # set JWT_SECRET
npm run seed
npm run dev

# Check
npm run lint
npm test
```

## Code Style
- Use meaningful variable names
- Comment complex logic
- Follow existing patterns

## Questions?
Open an issue for questions about contributing.
