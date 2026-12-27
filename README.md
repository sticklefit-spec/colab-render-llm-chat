# Colab + Render LLM chat

A lightweight HTTPS chat prototype: a free [Render](https://render.com) Node web service hosts the UI and proxies streaming completions to an OpenAI-compatible backend running on a free Colab T4 GPU.

The Colab notebook starts Ollama, wraps it with a bearer-token proxy, and publishes a temporary `https://*.trycloudflare.com` URL. Paste that URL and token into the Render app's **Backend Settings** whenever the Colab runtime restarts.

## What is in this repo

| Path | Purpose |
| --- | --- |
| `colab_llm_backend.ipynb` | Verified Colab notebook: GPU check, Ollama, auth proxy, Cloudflare quick tunnel |
| `server.js` | Node HTTP server bound to `0.0.0.0:$PORT` |
| `public/` | Streaming chat UI with browser history, system prompt, model selector, and connection status |
| `render.yaml` | Blueprint for a free Render web service |
| `package.json` | `npm start` → `node server.js` |

## Architecture

1. Open `colab_llm_backend.ipynb` in Colab with a **T4 GPU**.
2. Run every cell and keep the last cell running.
3. Copy the printed **Backend URL**, **Bearer token**, and **model**.
4. Deploy this repository to Render from GitHub.
5. Open the Render URL, unlock **Backend Settings** with `ADMIN_PASSWORD`, paste the Colab values, then click **Test Connection**.

Render terminates HTTPS at the edge. The Node process speaks HTTP on `PORT` and forwards chat traffic to the Colab tunnel.

## Deploy on Render

This repository is meant to be deployed on Render from GitHub.

1. In the Render Dashboard, choose **New → Blueprint**.
2. Connect `sticklefit-spec/colab-render-llm-chat`.
3. Apply `render.yaml`. Render creates a free Node web service with:
   - `healthCheckPath: /healthz`
   - `buildCommand: npm install`
   - `startCommand: npm start`
   - `ADMIN_PASSWORD` generated automatically
   - `DEFAULT_MODEL=qwen2.5:7b`
   - optional `BACKEND_URL` and `BACKEND_API_KEY` prompts
4. After the first deploy, open the service **Environment** page and copy `ADMIN_PASSWORD`.
5. Open the `onrender.com` URL and save the Colab backend values in **Backend Settings**.

You can also create a **Web Service** from the same GitHub repo and set the same environment variables by hand.

### Environment variables

| Name | Required | Notes |
| --- | --- | --- |
| `PORT` | Set by Render | Defaults to `3000` locally |
| `ADMIN_PASSWORD` | Yes, to change backend settings | Blueprint generates this value |
| `DEFAULT_MODEL` | No | Defaults to `qwen2.5:7b` |
| `BACKEND_URL` | No | Initial Colab tunnel URL; can be updated later in the UI |
| `BACKEND_API_KEY` | No | Initial bearer token; can be updated later in the UI |

Backend settings saved in the UI live in process memory. They survive for the life of the running instance and apply immediately, which is what lets you paste a fresh Colab URL without redeploying. A Render restart, redeploy, or free-tier spin-down reloads the environment-variable defaults, so paste the current Colab URL and token again after the service wakes up if those values were only stored in the UI.

Free Render web services spin down after 15 minutes of idle time and can take about a minute to wake.

## HTTP API

- `GET /healthz` → `{"ok":true}`
- `GET /api/config` → public model and configuration flags
- `GET /api/status` → probes the configured backend (`/v1/models`, then `/api/tags`)
- `POST /api/admin/unlock` → `{ "password": "..." }`
- `GET /api/settings` and `POST /api/settings` → admin-only backend URL, token, and model
- `POST /api/chat` → proxies to `{BACKEND_URL}/v1/chat/completions` and streams tokens back to the browser. Sends `Authorization: Bearer <token>` when a token is configured.

## Run locally

```bash
export ADMIN_PASSWORD='choose-a-local-password'
export DEFAULT_MODEL='qwen2.5:7b'
npm install
npm start
```

The app listens on [http://localhost:3000](http://localhost:3000). Point **Backend Settings** at a running Colab tunnel or any OpenAI-compatible server.

Health check:

```bash
curl -s http://127.0.0.1:3000/healthz
```

## Colab notes

- Use **Runtime → Change runtime type → T4 GPU** before running the notebook.
- The default model is `qwen2.5:7b`.
- The Cloudflare quick-tunnel URL changes every time the runtime restarts.
- Keep the last notebook cell running for as long as you want the backend to stay reachable.
