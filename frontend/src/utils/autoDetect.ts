import type { Repository } from "../api";

export interface DetectedRepoConfig {
  setup_command: string;
  test_command: string;
  docker_image: string;
  source: string;
}

interface GitHubContentItem {
  name: string;
  type: string;
}

function fallbackByLanguage(language: string): DetectedRepoConfig {
  const lang = language.toLowerCase();
  if (lang === "typescript" || lang === "javascript") {
    return {
      setup_command: "if [ -f package-lock.json ]; then npm ci; else npm install; fi",
      test_command: "npm test",
      docker_image: "node:22-slim",
      source: `${language} language default`,
    };
  }
  if (lang === "python") {
    return {
      setup_command:
        "if [ -f requirements.txt ]; then pip install -r requirements.txt; fi && pip install pytest",
      test_command: "python -m pytest -q",
      docker_image: "python:3.12-slim",
      source: "Python language default",
    };
  }
  if (lang === "go") {
    return {
      setup_command: "go mod download",
      test_command: "go test ./...",
      docker_image: "golang:1.23-alpine",
      source: "Go language default",
    };
  }
  if (lang === "css" || lang === "html") {
    return {
      setup_command: "npm ci",
      test_command: "npm run build",
      docker_image: "node:22-slim",
      source: `${language} static/web default`,
    };
  }
  return {
    setup_command: "npm ci",
    test_command: "npm test",
    docker_image: "node:22-slim",
    source: "default preset",
  };
}

export async function autoDetectRepoConfig(
  repo: Repository,
): Promise<DetectedRepoConfig> {
  if (!repo.private) {
    try {
      const res = await fetch(
        `https://api.github.com/repos/${repo.full_name}/contents`,
        { headers: { Accept: "application/vnd.github+json" } },
      );
      if (res.ok) {
        const items = (await res.json()) as GitHubContentItem[];
        const names = new Set(items.map((item) => item.name.toLowerCase()));

        if (names.has("package.json")) {
          const setupCmd = names.has("pnpm-lock.yaml")
            ? "corepack enable && pnpm install --frozen-lockfile"
            : names.has("yarn.lock")
              ? "yarn install --frozen-lockfile"
              : names.has("package-lock.json")
                ? "npm ci"
                : "npm install";

          let testCmd = "npm test";
          try {
            const pkgRes = await fetch(
              `https://api.github.com/repos/${repo.full_name}/contents/package.json`,
              { headers: { Accept: "application/vnd.github.raw+json" } },
            );
            if (pkgRes.ok) {
              const pkg = (await pkgRes.json()) as {
                scripts?: Record<string, string>;
              };
              const scripts = pkg.scripts ?? {};
              if (scripts.test && !scripts.test.includes("no test specified")) {
                testCmd = "npm test";
              } else if (scripts.lint) {
                testCmd = "npm run lint";
              } else if (scripts.build) {
                testCmd = "npm run build";
              }
            }
          } catch {
          }

          return {
            setup_command: setupCmd,
            test_command: testCmd,
            docker_image: "node:22-slim",
            source: "detected from package.json",
          };
        }

        const hasPyTestFile = items.some(
          (item) =>
            item.name.endsWith(".py") &&
            (item.name.startsWith("test_") || item.name.endsWith("_test.py")),
        );
        if (
          names.has("requirements.txt") ||
          names.has("requirements-dev.txt") ||
          names.has("pyproject.toml") ||
          names.has("manage.py") ||
          names.has("setup.py") ||
          hasPyTestFile
        ) {
          const setupParts: string[] = [];
          if (names.has("requirements.txt")) {
            setupParts.push("pip install -r requirements.txt");
          } else if (names.has("pyproject.toml") || names.has("setup.py")) {
            setupParts.push("pip install -e .");
          }
          if (names.has("manage.py")) {
            return {
              setup_command: setupParts.join(" && "),
              test_command: "python manage.py test",
              docker_image: "python:3.12-slim",
              source: "detected from Django project",
            };
          }
          setupParts.push("pip install pytest");
          return {
            setup_command: setupParts.join(" && "),
            test_command: "python -m pytest -q",
            docker_image: "python:3.12-slim",
            source: "detected from Python files",
          };
        }

        if (names.has("go.mod")) {
          return {
            setup_command: "go mod download",
            test_command: "go test ./...",
            docker_image: "golang:1.23-alpine",
            source: "detected from go.mod",
          };
        }
      }
    } catch {
    }
  }

  return fallbackByLanguage(repo.language);
}
