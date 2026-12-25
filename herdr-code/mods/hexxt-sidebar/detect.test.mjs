// Tests for detect.js: node ~/.config/herdr-app/mods/hexxt-sidebar/detect.test.mjs
// Each case is a process chain, listener first, up to (not including) the shell.
import { nameOf, isAgent, serverPorts, dockerContainers, containerName } from "./detect.js";

const P = "/Users/me/code/app";
const PNPM = "node /Users/me/Library/pnpm/store/v11/links/@/pnpm/9.15.0/abc/node_modules/pnpm/bin/pnpm.cjs run dev";
const PY = "/opt/homebrew/Cellar/python@3.13/3.13.1/Frameworks/Python.framework/Versions/3.13/Resources/Python.app/Contents/MacOS/Python";

const names = [
  // JavaScript
  ["vite via npm", ["node " + P + "/node_modules/.bin/../vite/bin/vite.js", "sh -c vite", "npm run dev"], "vite"],
  ["vite via pnpm store", ["node " + P + "/node_modules/.pnpm/vite@5.4.0/node_modules/vite/bin/vite.js dev", "sh -c vite dev", PNPM], "vite"],
  ["next dev (renamed child)", ["next-server (v16.2.9)", "node " + P + "/node_modules/.bin/../next/dist/bin/next dev", PNPM], "next.js"],
  ["next start", ["next-server (v15.0.0)", "node " + P + "/node_modules/next/dist/bin/next start"], "next.js"],
  ["nuxt", ["node " + P + "/node_modules/nuxi/bin/nuxi.mjs dev", "npm run dev"], "nuxt"],
  ["astro", ["node " + P + "/node_modules/.bin/astro dev", "pnpm dev"], "astro"],
  ["sveltekit (vite)", ["node " + P + "/node_modules/vite/bin/vite.js dev", "npm run dev"], "vite"],
  ["remix vite", ["node " + P + "/node_modules/@remix-run/dev/dist/cli.js vite:dev"], "remix"],
  ["angular", ["ng serve", "npm start"], "angular"],
  ["angular via node", ["node " + P + "/node_modules/@angular/cli/bin/ng.js serve"], "angular"],
  ["storybook", ["node " + P + "/node_modules/storybook/bin/index.cjs dev -p 6006", "npm run storybook"], "storybook"],
  ["webpack-dev-server", ["node " + P + "/node_modules/.bin/webpack-dev-server --mode development"], "webpack"],
  ["webpack serve", ["node " + P + "/node_modules/webpack-cli/bin/cli.js serve"], "webpack"],
  ["expo / metro", ["node " + P + "/node_modules/@expo/cli/build/bin/cli start", "node " + P + "/node_modules/.bin/expo start", "npx expo start"], "expo"],
  ["wrangler (workerd listens)", [P + "/node_modules/@cloudflare/workerd-darwin-arm64/bin/workerd serve --binary", "node " + P + "/node_modules/wrangler/wrangler-dist/cli.js dev", "npm run dev"], "wrangler"],
  ["turbo monorepo", ["node " + P + "/apps/web/node_modules/.bin/../next/dist/bin/next dev", "sh -c next dev", "turbo run dev"], "next.js"],
  ["turbo platform binary", ["node " + P + "/node_modules/.pnpm/astro@7.4.12/node_modules/astro/bin/astro.mjs dev --port 4321", PNPM, P + "/node_modules/.pnpm/@turbo+darwin-arm64@2.11.10/node_modules/@turbo/darwin-arm64/bin/turbo run dev", "node " + P + "/node_modules/.bin/../.pnpm/turbo@2.11.10/node_modules/turbo/bin/turbo run dev"], "astro"],
  ["concurrently + vite", ["node " + P + "/node_modules/vite/bin/vite.js", "sh -c vite", "node " + P + "/node_modules/concurrently/dist/bin/concurrently.js vite tsx", "npm run dev"], "vite"],
  ["tsx watch server", ["node --require " + P + "/node_modules/tsx/dist/preflight.cjs --import file://" + P + "/node_modules/tsx/dist/loader.mjs src/server.ts", "node " + P + "/node_modules/.bin/tsx watch src/server.ts", "npm run dev"], "tsx"],
  ["nodemon", ["node server.js", "node " + P + "/node_modules/.bin/nodemon server.js"], "nodemon"],
  ["plain node", ["node server.mjs"], "node"],
  ["bun dev script", ["bun run --hot src/index.ts", "bun dev"], "bun"],
  ["bun + vite", ["bun " + P + "/node_modules/.bin/vite", "bun run dev"], "vite"],
  ["deno task", ["deno run -A --watch main.ts", "deno task dev"], "deno"],
  ["deno serve", ["deno serve --port 8000 main.ts"], "deno"],
  ["json-server", ["node " + P + "/node_modules/.bin/json-server db.json"], "json-server"],
  ["firebase emulators (java)", ["java -Dgoogle.cloud_firestore.debug_log_level=FINE -jar /Users/me/.cache/firebase/emulators/cloud-firestore-emulator-v1.19.7.jar", "node /opt/homebrew/lib/node_modules/firebase-tools/lib/bin/firebase.js emulators:start"], "firebase"],
  ["vercel dev", ["node /opt/homebrew/lib/node_modules/vercel/dist/index.js dev"], "vercel"],
  ["own dev.sh starting vite", ["node " + P + "/node_modules/vite/bin/vite.js", "bash ./dev.sh"], "vite"],
  ["cross-env", ["node " + P + "/node_modules/.bin/../next/dist/bin/next dev", "node " + P + "/node_modules/.bin/cross-env NODE_ENV=dev next dev"], "next.js"],
  // Python
  ["http.server (macOS python)", [PY + " -m http.server 8000"], "http.server"],
  ["uvicorn console script", [P + "/.venv/bin/python " + P + "/.venv/bin/uvicorn app:app --reload", PY + " " + P + "/.venv/bin/uvicorn app:app --reload"], "uvicorn"],
  ["uvicorn via uv run", [P + "/.venv/bin/python3 " + P + "/.venv/bin/uvicorn main:app", "uv run uvicorn main:app"], "uvicorn"],
  ["python -m uvicorn", ["python3 -m uvicorn main:app"], "uvicorn"],
  ["fastapi dev", [P + "/.venv/bin/python3 " + P + "/.venv/bin/fastapi dev main.py"], "fastapi"],
  ["django runserver reloader", [PY + " manage.py runserver", PY + " manage.py runserver"], "django"],
  ["python -m django", ["python -m django runserver"], "django"],
  ["flask run", [P + "/.venv/bin/python " + P + "/.venv/bin/flask run"], "flask"],
  ["gunicorn worker", ["gunicorn: worker [app:app]", "gunicorn: master [app:app]"], "gunicorn"],
  ["streamlit", [P + "/.venv/bin/python " + P + "/.venv/bin/streamlit run app.py"], "streamlit"],
  ["jupyter lab", [PY + " /opt/homebrew/bin/jupyter-lab"], "jupyter"],
  ["mkdocs", [PY + " " + P + "/.venv/bin/mkdocs serve", "poetry run mkdocs serve"], "mkdocs"],
  ["plain python app", ["python3 app.py"], "python"],
  // Ruby, PHP
  ["rails via bin/dev", ["puma 6.4.2 (tcp://localhost:3000) [app]", "ruby bin/rails server", "foreman start -f Procfile.dev", "sh bin/dev"], "rails"],
  ["rails server", ["ruby bin/rails server -p 3000"], "rails"],
  ["jekyll", ["ruby /opt/homebrew/lib/ruby/gems/3.3.0/bin/jekyll serve", "bundle exec jekyll serve"], "jekyll"],
  ["laravel artisan serve", ["php -S 127.0.0.1:8000 server.php", "php artisan serve"], "laravel"],
  ["php -S", ["php -S localhost:8080 -t public"], "php"],
  // Go, Rust, others
  ["go run", ["/var/folders/xy/T/go-build123/b001/exe/api", "go run ./cmd/api"], "api"],
  ["go run main", ["/var/folders/xy/T/go-build123/b001/exe/main", "go run ."], "go run"],
  ["air", [P + "/tmp/main", "air"], "air"],
  ["cargo run", [P + "/target/debug/server", "cargo run"], "server"],
  ["cargo watch run", [P + "/target/debug/api", "cargo run", "cargo watch -x run"], "api"],
  ["trunk", ["trunk serve"], "trunk"],
  ["hugo", ["hugo server -D"], "hugo"],
  ["phoenix", ["/opt/homebrew/Cellar/erlang/27/lib/erlang/erts-15/bin/beam.smp -- -root /opt/homebrew -- -extra --no-halt", "mix phx.server"], "phoenix"],
  ["dotnet run", [P + "/bin/Debug/net8.0/Api", "dotnet run"], "Api"],
  ["spring boot jar", ["java -jar target/demo-0.0.1-SNAPSHOT.jar"], "demo"],
  ["caddy", ["caddy run --config Caddyfile"], "caddy"],
  ["kubectl port-forward", ["kubectl port-forward svc/api 8080:80"], "port-forward"],
  ["ssh tunnel", ["ssh -N -L 5432:db.internal:5432 bastion"], "ssh tunnel"],
  // Databases started in a terminal
  ["postgres", ["/opt/homebrew/opt/postgresql@16/bin/postgres -D /opt/homebrew/var/postgresql@16"], "postgres"],
  ["redis", ["redis-server *:6379"], "redis"],
  ["mongod", ["mongod --dbpath ./data"], "mongodb"],
  ["ollama", ["/Applications/Ollama.app/Contents/Resources/ollama serve"], "ollama"],
  ["own binary", ["./my-proxy --port 9000"], "my-proxy"],
];

const agents = [
  ["claude", "claude --resume 331a", true],
  ["claude via node", "node /Users/me/.npm/_npx/abc/node_modules/@anthropic-ai/claude-code/cli.js", true],
  ["claude versioned binary", "/Users/me/.local/share/claude/versions/2.1.340", true],
  ["omp sidecar", "/Users/me/.bun/bin/bun /Users/me/.omp/sidecar/antigravity-masking-proxy.ts", true],
  ["claude's MCP server is not itself an agent", "/Users/me/code/figma-mcp-go/bin/figma-mcp-go", false],
  ["omp", "omp", true],
  ["omp via bun", "bun /Users/me/.bun/bin/omp", true],
  ["vite", "node node_modules/vite/bin/vite.js", false],
];

let failed = 0;
for (const [label, chain, want] of names) {
  const got = nameOf(chain);
  if (got !== want) { failed++; console.log(`FAIL name  ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
}
for (const [label, args, want] of agents) {
  const got = isAgent(args);
  if (got !== want) { failed++; console.log(`FAIL agent ${label}: got ${got}, want ${want}`); }
}
const ports = [
  [[3000, 9229], "node --inspect server.js", [3000]],
  [[3000, 9230], "node --inspect=127.0.0.1:9230 server.js", [3000]],
  [[9229], "node --inspect server.js", [9229]],
  [[5173], "node vite.js", [5173]],
];
for (const [list, args, want] of ports) {
  const got = serverPorts(list, args);
  if (JSON.stringify(got) !== JSON.stringify(want)) { failed++; console.log(`FAIL ports ${args}: got ${got}`); }
}
const docker = dockerContainers([
  JSON.stringify({ ID: "a1", Image: "postgres:16", Names: "app-db-1", Ports: "0.0.0.0:5432->5432/tcp, :::5432->5432/tcp",
    Labels: "com.docker.compose.project=app,com.docker.compose.project.working_dir=/Users/me/code/app,com.docker.compose.service=db" }),
  JSON.stringify({ ID: "b2", Image: "ghcr.io/acme/redis:7-alpine", Names: "cache", Ports: "127.0.0.1:6380->6379/tcp", Labels: "" }),
  JSON.stringify({ ID: "c3", Image: "busybox", Names: "idle", Ports: "", Labels: "" }),
].join("\n"));
const dockerWant = [["db", [5432], "/Users/me/code/app"], ["redis", [6380], null]];
if (docker.length !== 2) { failed++; console.log(`FAIL docker count ${docker.length}`); }
dockerWant.forEach(([name, p, folder], i) => {
  const c = docker[i];
  if (!c || containerName(c) !== name || JSON.stringify(c.ports) !== JSON.stringify(p) || c.folder !== folder) {
    failed++; console.log(`FAIL docker ${i}: ${JSON.stringify(c)} name=${c && containerName(c)}`);
  }
});

const total = names.length + agents.length + ports.length + 3;
console.log(failed ? `${failed} of ${total} failed` : `all ${total} passed`);
process.exit(failed ? 1 : 0);
