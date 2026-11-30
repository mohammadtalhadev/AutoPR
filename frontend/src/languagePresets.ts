// Language presets for repository sandbox configuration: selecting one fills
// setup command, test command, and Docker image while leaving every field editable.
// Python, Node.js, Go, Rust, and PHP align with repositories/services.py detection.

export interface LanguagePreset {
  id: string;
  label: string;
  dockerImage: string;
  setupCommand: string;
  testCommand: string;
}

export const LANGUAGE_PRESETS: LanguagePreset[] = [
  {
    id: "python",
    label: "Python",
    dockerImage: "python:3.12-slim",
    setupCommand:
      "if [ -f requirements.txt ]; then pip install -r requirements.txt; fi && pip install pytest",
    testCommand: "python -m pytest -q",
  },
  {
    id: "node",
    label: "Node.js",
    dockerImage: "node:22-slim",
    setupCommand: "if [ -f package-lock.json ]; then npm ci; else npm install; fi",
    testCommand: "npm test",
  },
  {
    id: "java",
    label: "Java (Maven)",
    dockerImage: "maven:3.9-eclipse-temurin-21",
    setupCommand: "mvn -q dependency:go-offline",
    testCommand: "mvn test",
  },
  {
    id: "go",
    label: "Go",
    dockerImage: "golang:1.22",
    setupCommand: "go mod download",
    testCommand: "go test ./...",
  },
  {
    id: "ruby",
    label: "Ruby",
    dockerImage: "ruby:3.3-slim",
    setupCommand: "bundle install",
    testCommand: "bundle exec rspec",
  },
  {
    id: "php",
    label: "PHP",
    dockerImage: "php:8.3-cli",
    setupCommand: "composer install",
    testCommand: "vendor/bin/phpunit",
  },
  {
    id: "dotnet",
    label: ".NET",
    dockerImage: "mcr.microsoft.com/dotnet/sdk:8.0",
    setupCommand: "dotnet restore",
    testCommand: "dotnet test",
  },
  {
    id: "rust",
    label: "Rust",
    dockerImage: "rust:1.83",
    setupCommand: "cargo fetch",
    testCommand: "cargo test",
  },
];
