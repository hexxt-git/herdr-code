// What a listening process is, from its process chain. Pure functions only (no
// "herdr" imports), so they can be tested with plain node:
//   node ~/.config/herdr-app/mods/hexxt-sidebar/detect.test.mjs
//
// A chain is the listener's command line first, then its parent's, up to (not
// including) the terminal's shell. Each command line is classified as:
//   - a wrapper: it only starts something else (npm, pnpm, uv, make, sh -c, ...)
//   - generic:   an interpreter running your own script (node server.js, python app.py)
//   - specific:  a known tool or a program of its own (vite, uvicorn, redis, ./target/debug/api)
// The name shown is the outermost specific one (what you typed, minus launchers),
// else the innermost generic one, else the listener's program.

const base = (p) => (p ?? "").replace(/\/+$/, "").split("/").pop();

// Programs that only start other programs.
const WRAPPERS = new Set([
  "npm", "npx", "pnpm", "pnpx", "yarn", "yarnpkg", "bunx", "corepack",
  "uv", "uvx", "poetry", "pipenv", "pdm", "hatch", "rye", "conda", "mamba", "micromamba",
  "make", "gmake", "just", "task", "mage", "turbo", "nx", "lerna", "rush", "moon",
  "concurrently", "npm-run-all", "npm-run-all2", "run-p", "run-s", "wireit",
  "foreman", "overmind", "hivemind", "honcho", "goreman", "procfile",
  "env", "sudo", "nohup", "time", "caffeinate", "exec", "command", "xargs",
  "watchexec", "entr", "watchman-make", "chokidar", "onchange",
  "direnv", "mise", "asdf", "rtx", "op", "dotenv", "dotenvx", "doppler", "infisical", "aws-vault", "with-env",
  "bundle", "bundler", "rbenv", "rvm", "pyenv", "nvm", "fnm", "volta", "nix", "nix-shell", "devbox",
  "cross-env", "env-cmd", "dotenv-cli", "node-dev",
]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "fish", "ksh"]);
const PY = /^(python|pypy)(\d+(\.\d+)?)?$/;

// Known names, by package, program or script.
const KNOWN = {
  // JS frameworks and dev servers
  next: "next.js", "next-server": "next.js", nuxt: "nuxt", nuxi: "nuxt", vite: "vite", astro: "astro",
  "@remix-run/dev": "remix", remix: "remix", "react-router": "react-router", "@react-router/dev": "react-router",
  "@sveltejs/kit": "sveltekit", "svelte-kit": "sveltekit", "react-scripts": "react-scripts", "@angular/cli": "angular", ng: "angular",
  "webpack-dev-server": "webpack", webpack: "webpack", "webpack-cli": "webpack", rspack: "rspack", "@rspack/cli": "rspack",
  parcel: "parcel", "parcel-bundler": "parcel", esbuild: "esbuild", rollup: "rollup", snowpack: "snowpack", wmr: "wmr",
  gatsby: "gatsby", "@docusaurus/core": "docusaurus", docusaurus: "docusaurus", vitepress: "vitepress", vuepress: "vuepress",
  "@11ty/eleventy": "eleventy", eleventy: "eleventy", storybook: "storybook", "@storybook/cli": "storybook", "start-storybook": "storybook",
  expo: "expo", "@expo/cli": "expo", "react-native": "metro", metro: "metro", "@react-native-community/cli": "metro",
  "@nestjs/cli": "nestjs", nest: "nestjs", "@redwoodjs/cli": "redwood", rw: "redwood", "@builder.io/qwik": "qwik", solid: "solid", "@solidjs/start": "solid-start", vinxi: "vinxi",
  wrangler: "wrangler", workerd: "wrangler", miniflare: "miniflare", vercel: "vercel", netlify: "netlify", "netlify-cli": "netlify",
  "firebase-tools": "firebase", firebase: "firebase", "@angular-devkit/build-angular": "angular", "@nx/js": "nx",
  serve: "serve", "http-server": "http-server", "live-server": "live-server", "browser-sync": "browsersync", "lite-server": "lite-server",
  "json-server": "json-server", "@mockoon/cli": "mockoon", prism: "prism", "@stoplight/prism-cli": "prism",
  tsx: "tsx", "ts-node": "ts-node", "ts-node-dev": "ts-node-dev", nodemon: "nodemon", "node-dev-server": "node",
  "@hono/node-server": "hono", hono: "hono", elysia: "elysia", fastify: "fastify", "fastify-cli": "fastify", "@adonisjs/core": "adonis", ace: "adonis",
  "@sanity/cli": "sanity", sanity: "sanity", "@strapi/strapi": "strapi", strapi: "strapi", "payload": "payload", keystone: "keystone",
  prisma: "prisma studio", "drizzle-kit": "drizzle studio", "@playwright/test": "playwright", playwright: "playwright", cypress: "cypress",
  "@vitest/ui": "vitest", vitest: "vitest", jest: "jest", karma: "karma", "@web/dev-server": "web-dev-server", wds: "web-dev-server",
  "@tauri-apps/cli": "tauri", tauri: "tauri", electron: "electron", "electron-vite": "electron-vite", "@electron-forge/cli": "electron-forge",
  "@ionic/cli": "ionic", ionic: "ionic", "@capacitor/cli": "capacitor", meteor: "meteor", hexo: "hexo", "@marp-team/marp-cli": "marp",
  // Python
  uvicorn: "uvicorn", gunicorn: "gunicorn", hypercorn: "hypercorn", granian: "granian", daphne: "daphne", waitress: "waitress",
  "waitress-serve": "waitress", flask: "flask", fastapi: "fastapi", django: "django", "django-admin": "django", "manage.py": "django",
  streamlit: "streamlit", gradio: "gradio", jupyter: "jupyter", "jupyter-lab": "jupyter", "jupyter-notebook": "jupyter",
  jupyterlab: "jupyter", notebook: "jupyter", voila: "voila", marimo: "marimo", panel: "panel", bokeh: "bokeh", dash: "dash",
  mkdocs: "mkdocs", sphinx: "sphinx", "sphinx-autobuild": "sphinx", pelican: "pelican", "http.server": "http.server",
  SimpleHTTPServer: "http.server", aiohttp: "aiohttp", sanic: "sanic", tornado: "tornado", litestar: "litestar", celery: "celery flower",
  flower: "flower", mlflow: "mlflow", tensorboard: "tensorboard", "label-studio": "label-studio", chainlit: "chainlit", reflex: "reflex",
  "langgraph": "langgraph", "datasette": "datasette", "pyftpdlib": "ftp", "smtpd": "smtp", "aiosmtpd": "smtp",
  // Ruby
  rails: "rails", puma: "puma", unicorn: "unicorn", thin: "thin", falcon: "falcon", rackup: "rack", jekyll: "jekyll",
  middleman: "middleman", sinatra: "sinatra", hanami: "hanami", foreman: "foreman", "bin/dev": "rails",
  // PHP
  artisan: "laravel", symfony: "symfony", "wp": "wordpress", valet: "valet", "frankenphp": "frankenphp", "php-fpm": "php-fpm",
  // Go, Rust, others
  air: "air", hugo: "hugo", zola: "zola", mdbook: "mdbook", trunk: "trunk", dx: "dioxus", "cargo-leptos": "leptos",
  "cargo-shuttle": "shuttle", buffalo: "buffalo", gin: "gin", templ: "templ", caddy: "caddy", nginx: "nginx", httpd: "apache",
  traefik: "traefik", envoy: "envoy", haproxy: "haproxy", ngrok: "ngrok", cloudflared: "cloudflared", "tailscale": "tailscale",
  mix: "mix", iex: "iex", "phx.server": "phoenix", gleam: "gleam", dotnet: "dotnet", sbt: "sbt", lein: "leiningen", clj: "clojure",
  "shadow-cljs": "shadow-cljs", stack: "stack", cabal: "cabal", ghcid: "ghcid", dune: "dune", zig: "zig", swift: "swift", vapor: "vapor",
  flutter: "flutter", dart: "dart", "dart-sass": "sass",
  // Databases and infrastructure
  postgres: "postgres", postmaster: "postgres", pg_ctl: "postgres", mysqld: "mysql", mariadbd: "mariadb", mongod: "mongodb", mongos: "mongodb",
  "redis-server": "redis", "valkey-server": "valkey", "keydb-server": "keydb", memcached: "memcached", "dragonfly": "dragonfly",
  clickhouse: "clickhouse", "clickhouse-server": "clickhouse", cockroach: "cockroachdb", surreal: "surrealdb", "influxd": "influxdb",
  "neo4j": "neo4j", "arangod": "arangodb", "couchdb": "couchdb", "etcd": "etcd", "consul": "consul", "vault": "vault", "nomad": "nomad",
  minio: "minio", "localstack": "localstack", "elasticsearch": "elasticsearch", "opensearch": "opensearch", "meilisearch": "meilisearch",
  "typesense-server": "typesense", qdrant: "qdrant", "chroma": "chroma", "weaviate": "weaviate", "ollama": "ollama", "llama-server": "llama.cpp",
  "vllm": "vllm", "lms": "lm studio", "nats-server": "nats", "rabbitmq-server": "rabbitmq", "beam.smp": "erlang", kafka: "kafka",
  "kafka-server-start.sh": "kafka", zookeeper: "zookeeper", "pulsar": "pulsar", "temporal": "temporal", "temporalite": "temporal",
  prometheus: "prometheus", "grafana-server": "grafana", grafana: "grafana", jaeger: "jaeger", "jaeger-all-in-one": "jaeger",
  "otelcol": "otel collector", "otelcol-contrib": "otel collector", "loki": "loki", "tempo": "tempo", "mailpit": "mailpit",
  "mailhog": "mailhog", "MailHog": "mailhog", "smtp4dev": "smtp4dev", "stripe": "stripe", "supabase": "supabase", "turso": "turso",
  "sqld": "libsql", "pocketbase": "pocketbase", "firebase-emulators": "firebase", "gcloud": "gcloud", "azurite": "azurite",
  "dynamodb-local": "dynamodb", "kubectl": "kubectl port-forward", "minikube": "minikube", "kind": "kind", "tilt": "tilt", "skaffold": "skaffold",
  "docker-proxy": "docker", "vpnkit": "docker", "com.docker.backend": "docker", "colima": "docker", "lima": "lima", "ssh": "ssh tunnel",
  "socat": "socat", "nc": "netcat", "ncat": "netcat", "netcat": "netcat", "websocat": "websocat", "mitmproxy": "mitmproxy",
  "mitmweb": "mitmproxy", "mitmdump": "mitmproxy", "code-server": "code-server", "ttyd": "ttyd", "gotty": "gotty",
};

const words = (args) => args.trim().split(/\s+/).filter(Boolean);
const program = (w) => base(w).replace(/^-/, "");
const known = (n) => n && (KNOWN[n] ?? KNOWN[n.toLowerCase()]);
// The package a node_modules path belongs to: the last node_modules/<pkg> in it.
function pkgOf(path) {
  const i = path.lastIndexOf("node_modules/");
  if (i < 0) return null;
  const rest = path.slice(i + "node_modules/".length).split("/");
  if (rest[0] === ".bin") return rest[1] ? rest[1] : null;
  return rest[0].startsWith("@") && rest[1] ? `${rest[0]}/${rest[1]}` : rest[0];
}
const firstArg = (w, from) => w.slice(from).find((x) => !x.startsWith("-"));

// One command line -> { kind: "wrapper" | "generic" | "specific", name }.
export function classify(raw) {
  const args = raw.replace(/node_modules\/\.bin\/\.\.\//g, "node_modules/");
  const w = words(args);
  if (!w.length) return { kind: "wrapper", name: "" };
  const exe = program(w[0]);
  const lower = exe.toLowerCase();

  // Some tools rename their process: "next-server (v16.2.9)", "postgres: checkpointer".
  const retitled = /^(next-server|postgres|redis-server|mongod|nginx|php-fpm|puma|unicorn|gunicorn|celery|beam\.smp)\b/.exec(args.trim());
  if (retitled) return { kind: "specific", name: known(retitled[1]) };

  // A node_modules package anywhere in the first few words: the tool itself.
  for (const x of w.slice(0, 4)) {
    const pkg = pkgOf(x);
    if (!pkg || pkg === ".pnpm") continue;
    // @turbo/darwin-arm64 and the like: turbo's platform binaries.
    if (WRAPPERS.has(pkg) || WRAPPERS.has(base(pkg)) || pkg.startsWith("@turbo/")) return { kind: "wrapper", name: pkg };
    return { kind: "specific", name: known(pkg) ?? pkg };
  }

  // Shells: `sh -c "..."` hands over; `bash ./run.sh` is your own script.
  if (SHELLS.has(lower)) {
    if (w.includes("-c")) return { kind: "wrapper", name: exe };
    const script = firstArg(w, 1);
    return script && known(base(script)) ? { kind: "specific", name: known(base(script)) } : { kind: "wrapper", name: exe };
  }
  if (WRAPPERS.has(lower)) return { kind: "wrapper", name: exe };

  // Python: `-m module`, then the script (venv console scripts are python + their path).
  if (PY.test(lower) || lower === "python.app" || /\/python[\d.]*$/i.test(w[0])) {
    const m = w.indexOf("-m");
    if (m > 0 && w[m + 1]) {
      const mod = w[m + 1];
      if (mod === "django" || mod.startsWith("django.")) return { kind: "specific", name: "django" };
      return known(mod) ? { kind: "specific", name: known(mod) } : { kind: "generic", name: "python" };
    }
    const script = firstArg(w, 1);
    const name = script && (known(base(script)) ?? known(base(script).replace(/\.py$/, "")));
    return name ? { kind: "specific", name } : { kind: "generic", name: "python" };
  }

  // Node, Bun, Deno, Ruby, PHP: a known script or subcommand, else the language.
  if (["node", "nodejs", "bun", "deno", "ruby", "php", "perl"].includes(lower)) {
    if (lower === "bun" && w[1] && !w[1].startsWith("-") && !/[./]/.test(w[1]) && !["run", "x"].includes(w[1]))
      return { kind: "wrapper", name: "bun" };                   // bun dev  -> a package script
    if (lower === "bun" && w[1] === "run" && w[2] && !/[./]/.test(w[2])) return { kind: "wrapper", name: "bun" };
    if (lower === "deno" && w[1] === "task") return { kind: "wrapper", name: "deno" };
    if (lower === "php" && w.includes("-S")) return { kind: "specific", name: "php" };
    const script = firstArg(w, lower === "deno" || (lower === "bun" && w[1] === "run") ? 2 : 1);
    const name = script && (known(base(script)) ?? known(base(script).replace(/\.(m?js|cjs|ts|mts|rb|php|pl)$/, "")));
    if (lower === "ruby" && /(^|\/)rails$/.test(script ?? "")) return { kind: "specific", name: "rails" };
    if (lower === "php" && base(script ?? "") === "artisan") return { kind: "specific", name: "laravel" };
    return name ? { kind: "specific", name } : { kind: "generic", name: lower === "nodejs" ? "node" : lower };
  }

  // Java: a jar's name, or a known main class.
  if (lower === "java") {
    const jar = w[w.indexOf("-jar") + 1];
    if (w.includes("-jar") && jar) return { kind: "specific", name: base(jar).replace(/(-\d[\w.-]*)?\.jar$/, "") };
    if (/kafka|zookeeper|elasticsearch|opensearch|keycloak|neo4j|cassandra|spring/i.test(args))
      return { kind: "specific", name: /kafka/i.test(args) ? "kafka" : /zookeeper/i.test(args) ? "zookeeper" : /elasticsearch/i.test(args) ? "elasticsearch"
        : /opensearch/i.test(args) ? "opensearch" : /keycloak/i.test(args) ? "keycloak" : /neo4j/i.test(args) ? "neo4j" : /cassandra/i.test(args) ? "cassandra" : "spring" };
    return { kind: "generic", name: "java" };
  }

  // Subcommand tools.
  if (lower === "go") return w[1] === "run" ? { kind: "generic", name: "go run" } : { kind: "wrapper", name: "go" };
  if (lower === "cargo") {
    if (w[1] === "run") return { kind: "generic", name: "cargo run" };
    if (["watch", "make", "x"].includes(w[1])) return { kind: "wrapper", name: "cargo" };
    if (w[1] && known(`cargo-${w[1]}`)) return { kind: "specific", name: known(`cargo-${w[1]}`) };
    return { kind: "wrapper", name: "cargo" };
  }
  if (lower === "dotnet") return { kind: "generic", name: "dotnet" };
  if (lower === "mix") return w.includes("phx.server") ? { kind: "specific", name: "phoenix" } : { kind: "generic", name: "mix" };
  if (lower === "iex") return w.includes("phx.server") ? { kind: "specific", name: "phoenix" } : { kind: "generic", name: "elixir" };
  if (lower === "docker" || lower === "docker-compose" || lower === "podman") return { kind: "wrapper", name: exe };
  if (lower === "kubectl" && w.includes("port-forward")) return { kind: "specific", name: "port-forward" };
  if (lower === "ssh" && w.some((x) => /^-[LRD]/.test(x))) return { kind: "specific", name: "ssh tunnel" };
  if (lower === "rails" || (lower === "bin/rails")) return { kind: "specific", name: "rails" };

  // A built program from a Go or Rust build folder: its own name.
  if (/\/go-build\d*\/.*\/exe\//.test(w[0])) return { kind: "specific", name: exe === "main" ? "go run" : exe };
  if (/\/target\/(debug|release)\//.test(w[0])) return { kind: "specific", name: exe };

  // Anything else: its own program. `unknown` when the name isn't one we know (your
  // own ./dev.sh): a known tool it starts is the better name.
  return { kind: "specific", name: known(exe) ?? exe, unknown: !known(exe) };
}

// The chain, listener first: the name to show.
export function nameOf(chain) {
  const classes = chain.map(classify);
  // 1. The outermost known tool (closest to the shell: what you ran, minus launchers).
  for (let i = classes.length - 1; i >= 0; i--) if (classes[i].kind === "specific" && !classes[i].unknown) return classes[i].name;
  // 2. The listener itself when it is a program of its own (a built binary).
  if (classes[0]?.kind === "specific") return classes[0].name;
  // 3. The outermost unknown program.
  for (let i = classes.length - 1; i >= 0; i--) if (classes[i].kind === "specific") return classes[i].name;
  // 4. The language, innermost.
  const generic = classes.find((c) => c.kind === "generic");
  if (generic) {
    // `go run` / `cargo run` built a program: name it after that program when it has a real name.
    if (generic.name === "go run" || generic.name === "cargo run") {
      const exe = program(words(chain[0])[0] ?? "");
      if (exe && !["main", "exe", "go", "cargo"].includes(exe)) return exe;
    }
    return generic.name;
  }
  return program(words(chain[0] ?? "")[0] ?? "") || "server";
}

// Agents whose processes (and everything they start) are not yours to list.
const AGENTS = new Set(["claude", "omp", "codex", "gemini", "opencode", "crush", "amp", "cursor-agent", "aider", "goose", "droid", "qwen", "kimi"]);
// Matched on the program or the script it runs, the agent's npm package, or Claude
// Code's versioned install (~/.local/share/claude/versions/2.1.340).
const AGENT_PATHS = /node_modules\/(@anthropic-ai\/claude-code|@openai\/codex|@google\/gemini-cli|opencode-ai|@sourcegraph\/amp|@qwen-code)\/|\/claude\/versions\/|\/\.omp\//;
export function isAgent(args, agents = AGENTS) {
  const w = words(args);
  if (AGENT_PATHS.test(w.slice(0, 2).join(" "))) return true;
  return [w[0], w[1]].some((x) => x && agents.has(program(x).replace(/\.(m?js|cjs|ts)$/, "").toLowerCase()));
}

// Ports a process lists that aren't the server: Node's debugger (--inspect).
export function serverPorts(ports, args) {
  const inspect = /--inspect(?:-brk|-wait)?(?:=(?:[\w.]+:)?(\d+))?/.exec(args);
  const skip = new Set();
  if (inspect) skip.add(Number(inspect[1] ?? 9229));
  const kept = ports.filter((p) => !skip.has(p));
  return kept.length ? kept : ports;
}

// `docker ps --format '{{json .}}'` lines -> every container listed, published ports or not.
export function allContainers(text) {
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let c;
    try { c = JSON.parse(line); } catch { continue; }
    const labels = Object.fromEntries((c.Labels ?? "").split(",").map((kv) => {
      const i = kv.indexOf("=");
      return i < 0 ? [kv, ""] : [kv.slice(0, i), kv.slice(i + 1)];
    }));
    const ports = [...new Set([...(c.Ports ?? "").matchAll(/(?:[\d.]+|\[?::\]?):(\d+)->\d+\/tcp/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
    out.push({
      id: c.ID, name: c.Names, image: c.Image, ports,
      project: labels["com.docker.compose.project"] ?? null,
      folder: labels["com.docker.compose.project.working_dir"] ?? null,
      service: labels["com.docker.compose.service"] ?? null,
      session: labels["org.testcontainers.session-id"] ?? null,
      health: c.HealthStatus && c.HealthStatus !== "none" ? c.HealthStatus : null,
    });
  }
  return out;
}

// Containers with published ports, for matching to the terminal that started them.
export function dockerContainers(text) {
  return allContainers(text).filter((c) => c.ports.length);
}

// A container's name for the list: its compose service, else its image without registry or tag.
export function containerName(c) {
  return c.service ?? base((c.image ?? c.name ?? "container").replace(/[:@].*$/, ""));
}
