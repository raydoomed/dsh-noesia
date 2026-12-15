import { fileURLToPath } from "node:url";
import Schema from "@deepseek-ai/schemastery";
import { readFile, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
// src/config.ts
const DEFAULT_VIDU_HOST = "https://api.vidu.cn";
const DEFAULT_TTS_URL = "https://api.deepseek.com/v1/tools/tts";
/** Read one value whether the loader passed a plain value or a volatile ref. */
function liveValue(value) {
	if (value !== null && typeof value === "object" && typeof value.get === "function") try {
		return value.get();
	} catch {
		return;
	}
	return value;
}
function textOf$1(value, fallback) {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}
function integerOf(value, fallback, min, max) {
	const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(max, Math.max(min, Math.round(parsed)));
}
/**
* Build a live view over the loader config. Volatile fields are references:
* reading a property each time picks up edits made on the plugin page without
* restarting the plugin.
*/
function normalizeConfig(raw) {
	const source = raw !== null && typeof raw === "object" ? raw : {};
	const read = (key) => liveValue(source[key]);
	return {
		get viduApiKey() {
			return textOf$1(read("viduApiKey"), "");
		},
		get deepseekApiKey() {
			return textOf$1(read("deepseekApiKey"), "");
		},
		get voiceId() {
			return textOf$1(read("voiceId"), "stella");
		},
		get maxSpeakChars() {
			return integerOf(read("maxSpeakChars"), 4e3, 200, 8e3);
		},
		get viduModel() {
			return textOf$1(read("viduModel"), "vidu-s2");
		},
		get viduApiHost() {
			const host = textOf$1(read("viduApiHost"), DEFAULT_VIDU_HOST).replace(/\/+$/, "");
			return /^https?:\/\//.test(host) ? host : DEFAULT_VIDU_HOST;
		},
		get deepseekTtsUrl() {
			return textOf$1(read("deepseekTtsUrl"), DEFAULT_TTS_URL);
		}
	};
}
/** DeepSeek TTS is the one capability every call mode needs. */
function hasSpeech(config) {
	return config.deepseekApiKey !== "";
}
/** The avatar mode additionally needs a Vidu key. */
function hasAvatar(config) {
	return hasSpeech(config) && config.viduApiKey !== "";
}
// src/vidu.ts
const IMAGE_PATH = new URL("../assets/greenscreen/noesia_greenscreen.png", import.meta.url);
const FRAME_BYTES = 960;
const FRAME_MS = 20;
function textOf(value) {
	return typeof value === "string" && value !== "" ? value : typeof value === "number" ? String(value) : void 0;
}
function rtcOf(raw) {
	if (raw === void 0) return void 0;
	const appId = textOf(raw.app_id ?? raw.appId) ?? "";
	const channelId = textOf(raw.channel_id ?? raw.channelId) ?? "";
	const userId = textOf(raw.user_id ?? raw.userId) ?? "";
	const token = textOf(raw.token) ?? "";
	if (channelId === "" || userId === "" || token === "") return void 0;
	const expire = Number(raw.token_expire_at ?? raw.tokenExpireAt ?? 0);
	return {
		provider: textOf(raw.provider) ?? "artc",
		appId,
		channelId,
		userId,
		token,
		...Number.isFinite(expire) && expire > 0 ? { expireAt: expire } : {}
	};
}
function rtcFrom(value, depth = 0) {
	if (depth > 4 || value === null || typeof value !== "object") return void 0;
	const record = value;
	const direct = rtcOf(record);
	if (direct !== void 0) return direct;
	for (const key of [
		"rtc",
		"managed_rtc",
		"rtc_info",
		"customer_rtc",
		"live",
		"data",
		"result"
	]) {
		const found = rtcFrom(record[key], depth + 1);
		if (found !== void 0) return found;
	}
}
let imageDataUri;
async function avatarDataUri() {
	if (imageDataUri !== void 0) return imageDataUri;
	imageDataUri = `data:image/png;base64,${(await readFile(IMAGE_PATH)).toString("base64")}`;
	return imageDataUri;
}
function billedSeconds(value) {
	if (value === null || typeof value !== "object") return void 0;
	const record = value;
	for (const key of [
		"billed_seconds",
		"billedSeconds",
		"duration_seconds"
	]) {
		const raw = record[key];
		if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return Math.round(raw);
	}
	for (const key of [
		"live",
		"data",
		"result",
		"usage",
		"billing"
	]) {
		const found = billedSeconds(record[key]);
		if (found !== void 0) return found;
	}
}
async function createLive(config, signal) {
	const image = await avatarDataUri();
	const response = await fetch(`${config.viduApiHost}/live/s_avatar/component`, {
		method: "POST",
		headers: {
			authorization: `Token ${config.viduApiKey}`,
			"content-type": "application/json"
		},
		body: JSON.stringify({
			model: config.viduModel,
			image_uri: image,
			managed_rtc: { provider: "artc" },
			action: {
				enabled: true,
				library_id: "0"
			}
		}),
		signal
	});
	const body = await response.text();
	if (!response.ok) throw new Error(`Vidu ${response.status}: ${body.slice(0, 300)}`);
	let parsed;
	try {
		parsed = JSON.parse(body);
	} catch {
		throw new Error(`Vidu returned non-JSON: ${body.slice(0, 200)}`);
	}
	const liveId = textOf(parsed.live?.id);
	const clientSecret = textOf(parsed.client_secret);
	if (liveId === void 0 || clientSecret === void 0) throw new Error(`Vidu response missing live.id/client_secret: ${body.slice(0, 300)}`);
	return {
		liveId,
		clientSecret,
		rtc: rtcFrom(parsed),
		raw: parsed
	};
}
async function readBilling(config, liveId, signal) {
	const response = await fetch(`${config.viduApiHost}/live/v1/lives/${encodeURIComponent(liveId)}`, {
		headers: { authorization: `Token ${config.viduApiKey}` },
		signal
	});
	if (!response.ok) return void 0;
	const body = await response.text();
	try {
		return billedSeconds(JSON.parse(body));
	} catch {
		return;
	}
}
function abortError$1() {
	const error = /* @__PURE__ */ new Error("aborted");
	error.name = "AbortError";
	return error;
}
function sleep(ms, signal) {
	if (signal.aborted) return Promise.reject(abortError$1());
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, Math.max(0, ms));
		const onAbort = () => {
			clearTimeout(timer);
			reject(abortError$1());
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});
}
function delay(ms) {
	return new Promise((resolve) => {
		setTimeout(resolve, Math.max(0, ms));
	});
}
var ViduStream = class {
	live;
	apiHost;
	hooks;
	socket;
	ready = false;
	closed = false;
	intentional = false;
	seq = 0;
	generation = 0;
	speaking = false;
	speechQueue = [];
	speechBytes = 0;
	speechDone = true;
	speechGeneration = 0;
	writer;
	silenceTimer;
	attempts = 0;
	retryTimer;
	initResolve;
	initReject;
	connId = randomUUID().replaceAll("-", "");
	constructor(live, apiHost, hooks) {
		this.live = live;
		this.apiHost = apiHost;
		this.hooks = hooks;
	}
	async open(signal) {
		const url = `${this.apiHost.replace(/^http/, "ws")}/live/v1/external-lives/${encodeURIComponent(this.live.liveId)}/stream?conn_id=${encodeURIComponent(this.connId)}&client_secret=${encodeURIComponent(this.live.clientSecret)}`;
		const socket = new WebSocket(url);
		this.socket = socket;
		await new Promise((resolve, reject) => {
			const onOpen = () => {
				cleanup();
				resolve();
			};
			const onError = () => {
				cleanup();
				reject(/* @__PURE__ */ new Error("Vidu control socket failed to open"));
			};
			const onAbort = () => {
				cleanup();
				reject(abortError$1());
			};
			const cleanup = () => {
				socket.removeEventListener("open", onOpen);
				socket.removeEventListener("error", onError);
				signal.removeEventListener("abort", onAbort);
			};
			socket.addEventListener("open", onOpen);
			socket.addEventListener("error", onError);
			signal.addEventListener("abort", onAbort, { once: true });
		});
		if (signal.aborted) throw abortError$1();
		socket.addEventListener("message", (event) => {
			this.receive(event.data);
		});
		socket.addEventListener("close", () => {
			if (this.intentional) return;
			this.closed = true;
			this.release(/* @__PURE__ */ new Error("Vidu control socket closed"));
		});
		socket.addEventListener("error", () => {
			if (this.intentional) return;
			this.closed = true;
			this.release(/* @__PURE__ */ new Error("Vidu control socket error"));
		});
		await this.initialize(signal);
	}
	initialize(signal) {
		if (this.ready) return Promise.resolve();
		return new Promise((resolve, reject) => {
			this.initResolve = resolve;
			this.initReject = reject;
			const onAbort = () => {
				signal.removeEventListener("abort", onAbort);
				reject(abortError$1());
			};
			signal.addEventListener("abort", onAbort, { once: true });
			this.sendInit();
		});
	}
	sendInit() {
		if (this.closed) return;
		if (this.attempts >= 12) {
			this.release(/* @__PURE__ */ new Error("Vidu conn_init timed out"));
			return;
		}
		this.attempts += 1;
		this.sendJson({
			type: 1,
			live_id: this.live.liveId,
			conn_id: this.connId,
			seq_id: ++this.seq,
			payload: { conn_init: { version: 1 } }
		});
		if (this.retryTimer !== void 0) clearTimeout(this.retryTimer);
		this.retryTimer = setTimeout(() => {
			if (!this.ready && !this.closed) this.sendInit();
		}, 2e3);
		this.retryTimer.unref?.();
	}
	release(error) {
		if (this.retryTimer !== void 0) clearTimeout(this.retryTimer);
		this.retryTimer = void 0;
		const reject = this.initReject;
		this.initReject = void 0;
		this.initResolve = void 0;
		if (reject !== void 0) reject(error ?? /* @__PURE__ */ new Error("Vidu stream closed"));
		else if (error !== void 0 && !this.intentional) this.hooks.onLost(error.message);
	}
	receive(data) {
		if (typeof data !== "string") return;
		let message;
		try {
			message = JSON.parse(data);
		} catch {
			return;
		}
		const type = message.type;
		if (type === 2 || message.event === "conn_init_ack") {
			const ack = (message.payload ?? {}).conn_init_ack ?? message;
			const success = ack.success === true;
			const code = typeof ack.error_code === "string" ? ack.error_code : "";
			if (success) {
				this.ready = true;
				const resolve = this.initResolve;
				this.initResolve = void 0;
				this.initReject = void 0;
				if (this.retryTimer !== void 0) clearTimeout(this.retryTimer);
				this.retryTimer = void 0;
				resolve?.();
				return;
			}
			if (code === "NOT_READY") {
				if (this.retryTimer !== void 0) clearTimeout(this.retryTimer);
				this.retryTimer = setTimeout(() => {
					if (!this.closed && !this.ready) this.sendInit();
				}, 2e3);
				this.retryTimer.unref?.();
				return;
			}
			this.release(/* @__PURE__ */ new Error(`Vidu conn_init failed${code === "" ? "" : `: ${code}`}`));
			return;
		}
		if (type === 6 || message.event === "force_hangup") {
			this.closed = true;
			this.release(/* @__PURE__ */ new Error("Vidu ended the session"));
		}
	}
	get isReady() {
		return this.ready && !this.closed;
	}
	async prime(seconds, signal) {
		if (!this.isReady || seconds <= 0) return;
		const frames = Math.ceil(seconds * 1e3 / FRAME_MS);
		const silence = new Uint8Array(FRAME_BYTES);
		const started = performance.now();
		for (let index = 0; index < frames; index += 1) {
			if (signal.aborted) throw abortError$1();
			if (this.closed) return;
			const wait = started + index * FRAME_MS - performance.now();
			if (wait > 0) await sleep(wait, signal);
			this.sendBinary(silence);
		}
	}
	/** type=9: the user's transcript, used by Vidu to drive gestures. */
	notifyUser(text) {
		if (!this.isReady || text.trim() === "") return;
		this.sendJson({
			type: 9,
			live_id: this.live.liveId,
			conn_id: this.connId,
			seq_id: ++this.seq,
			payload: { text_msg: {
				msg_id: randomUUID(),
				content: text.slice(0, 1e4),
				timestamp: Date.now()
			} }
		});
	}
	/** type=15: return the avatar to the closed-mouth idle pose. No ack. */
	resetBaseline() {
		if (!this.isReady) return;
		this.sendJson({
			type: 15,
			live_id: this.live.liveId,
			conn_id: this.connId,
			seq_id: ++this.seq
		});
	}
	/** Keep PCM flowing between replies. Without it the renderer can hold the
	*  last action frame (e.g. a heart gesture) instead of showing the reset. */
	startSilence() {
		if (this.silenceTimer !== void 0) return;
		const silence = new Uint8Array(FRAME_BYTES);
		this.silenceTimer = setInterval(() => {
			if (this.closed || this.speaking) return;
			this.sendBinary(silence);
		}, FRAME_MS);
		this.silenceTimer.unref?.();
	}
	/** Start one spoken reply. Text signals go out before any audio; PCM can
	*  then be appended as the TTS stream produces it. */
	async beginSpeech(text, signal, userText) {
		if (!this.isReady) throw new Error("Vidu stream is not ready");
		this.speaking = true;
		const generation = ++this.generation;
		this.speechGeneration = generation;
		this.speechQueue = [];
		this.speechBytes = 0;
		this.speechDone = false;
		try {
			await this.prime(.2, signal);
			if (this.closed || generation !== this.generation) return;
			if (userText !== void 0 && userText.trim() !== "") this.notifyUser(userText);
			this.sendJson({
				type: 10,
				live_id: this.live.liveId,
				conn_id: this.connId,
				seq_id: ++this.seq,
				payload: { text_msg: {
					msg_id: randomUUID(),
					content: text.slice(0, 1e4),
					timestamp: Date.now()
				} }
			});
			await sleep(80, signal);
			if (this.closed || generation !== this.generation) return;
			this.writer = this.writeSpeech(generation);
		} catch (error) {
			if (generation === this.generation) this.speaking = false;
			throw error;
		}
	}
	/** Append PCM while `beginSpeech`/`endSpeech` brackets the reply. */
	pushPcm(pcm) {
		if (!this.speaking || this.closed || pcm.byteLength === 0) return;
		const copy = pcm.slice();
		this.speechQueue.push(copy);
		this.speechBytes += copy.byteLength;
	}
	/** Mark the reply complete and wait until every queued frame was paced out. */
	async endSpeech(signal) {
		this.speechDone = true;
		const generation = this.speechGeneration;
		const writer = this.writer;
		this.writer = void 0;
		if (writer !== void 0) await writer;
		if (this.closed || generation !== this.generation) {
			this.speaking = false;
			return;
		}
		await sleep(250, signal).catch(() => void 0);
		if (!this.closed && generation === this.generation) this.resetBaseline();
		this.speaking = false;
	}
	async writeSpeech(generation) {
		let nextFrameAt = performance.now();
		const silence = new Uint8Array(FRAME_BYTES);
		while (!this.closed && generation === this.generation) {
			if (this.speechDone && this.speechBytes === 0) return;
			const wait = nextFrameAt - performance.now();
			if (wait > 0) await delay(wait);
			if (this.closed || generation !== this.generation) return;
			const frame = this.speechBytes >= FRAME_BYTES || this.speechDone ? this.takeSpeechFrame() : null;
			this.sendBinary(frame ?? silence);
			nextFrameAt = Math.max(performance.now(), nextFrameAt + FRAME_MS);
		}
	}
	takeSpeechFrame() {
		if (this.speechBytes === 0) return null;
		const frame = new Uint8Array(FRAME_BYTES);
		let filled = 0;
		while (filled < FRAME_BYTES && this.speechQueue.length > 0) {
			const head = this.speechQueue[0];
			const take = Math.min(FRAME_BYTES - filled, head.byteLength);
			frame.set(head.subarray(0, take), filled);
			filled += take;
			this.speechBytes -= take;
			if (take === head.byteLength) this.speechQueue.shift();
			else this.speechQueue[0] = head.subarray(take);
		}
		return filled === 0 ? null : frame;
	}
	interrupt() {
		this.generation += 1;
		this.speaking = false;
		this.speechDone = true;
		this.speechQueue = [];
		this.speechBytes = 0;
		this.sendJson({
			type: 7,
			live_id: this.live.liveId,
			conn_id: this.connId,
			seq_id: ++this.seq,
			payload: {}
		});
		this.resetBaseline();
	}
	hangup() {
		if (this.closed) return;
		this.intentional = true;
		this.sendJson({
			type: 5,
			live_id: this.live.liveId,
			conn_id: this.connId,
			seq_id: ++this.seq,
			payload: { hangup: { hangup_reason: "client_hangup" } }
		});
		this.close();
	}
	close() {
		this.closed = true;
		this.intentional = true;
		this.speaking = false;
		this.speechDone = true;
		this.speechQueue = [];
		this.speechBytes = 0;
		if (this.silenceTimer !== void 0) clearInterval(this.silenceTimer);
		this.silenceTimer = void 0;
		if (this.retryTimer !== void 0) clearTimeout(this.retryTimer);
		this.retryTimer = void 0;
		this.release(/* @__PURE__ */ new Error("Vidu stream closed"));
		try {
			this.socket?.close();
		} catch {}
	}
	sendJson(message) {
		if (this.closed) return;
		try {
			this.socket?.send(JSON.stringify(message));
		} catch {}
	}
	sendBinary(frame) {
		if (this.closed) return;
		try {
			this.socket?.send(frame);
		} catch {}
	}
};
// src/wav.ts
function ascii(bytes, offset, length) {
	let value = "";
	for (let index = 0; index < length; index += 1) value += String.fromCharCode(bytes[offset + index]);
	return value;
}
/** True when the bytes start with a RIFF/WAVE container header. */
function isWav(bytes) {
	return bytes.byteLength >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WAVE";
}
/** Some TTS deployments answer with WAV when PCM was requested; normalize either shape. */
function pcmFromAudioResponse(bytes) {
	if (!isWav(bytes)) return bytes;
	let offset = 12;
	while (offset + 8 <= bytes.byteLength) {
		const id = ascii(bytes, offset, 4);
		const size = new DataView(bytes.buffer, bytes.byteOffset + offset + 4, 4).getUint32(0, true);
		const start = offset + 8;
		if (id === "data") return bytes.subarray(start, Math.min(bytes.byteLength, start + size));
		offset = start + size + size % 2;
	}
	return /* @__PURE__ */ new Uint8Array(0);
}
// src/tts.ts
const RETRY_ATTEMPTS = 2;
const RETRY_BASE_MS = 400;
function detailOf(body) {
	try {
		const parsed = JSON.parse(body);
		return parsed.error?.message ?? parsed.message ?? body;
	} catch {
		return body;
	}
}
function mergeBytes(a, b) {
	if (a.byteLength === 0) return b;
	const joined = new Uint8Array(a.byteLength + b.byteLength);
	joined.set(a, 0);
	joined.set(b, a.byteLength);
	return joined;
}
function retryableStatus(status) {
	return status === 429 || status >= 500;
}
function pause(ms, signal) {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		let timer;
		const finish = () => {
			if (timer !== void 0) clearTimeout(timer);
			signal.removeEventListener("abort", finish);
			resolve();
		};
		timer = setTimeout(finish, ms);
		signal.addEventListener("abort", finish, { once: true });
	});
}
async function requestSpeech({ apiKey, text, voiceId, url, signal }) {
	for (let attempt = 0;; attempt += 1) {
		let response;
		try {
			response = await fetch(url, {
				method: "POST",
				headers: {
					authorization: `Bearer ${apiKey}`,
					"content-type": "application/json"
				},
				body: JSON.stringify({
					text,
					voice_id: voiceId,
					format: "pcm",
					filter_markdown: true
				}),
				signal
			});
		} catch (error) {
			if (signal.aborted || attempt >= RETRY_ATTEMPTS || !(error instanceof TypeError)) throw error;
			await pause(RETRY_BASE_MS * 2 ** attempt, signal);
			continue;
		}
		if (response.ok) return response;
		const body = await response.text().catch(() => "");
		const error = /* @__PURE__ */ new Error(`DeepSeek TTS ${response.status}${body === "" ? "" : `: ${detailOf(body).slice(0, 200)}`}`);
		if (!retryableStatus(response.status) || attempt >= RETRY_ATTEMPTS || signal.aborted) throw error;
		await pause(RETRY_BASE_MS * 2 ** attempt, signal);
	}
}
/** Read the TTS PCM body as it arrives and hand complete 16-bit samples to the
*  caller. DeepSeek returns raw s16le mono PCM; body chunk boundaries are not
*  guaranteed to align to samples. */
async function streamSynthesize(request, onPcm) {
	const response = await requestSpeech(request);
	if (response.body === null) {
		const bytes = pcmFromAudioResponse(new Uint8Array(await response.arrayBuffer()));
		if (bytes.byteLength > 0) onPcm(bytes);
		return;
	}
	const reader = response.body.getReader();
	let carry = /* @__PURE__ */ new Uint8Array(0);
	let total = 0;
	let pending = /* @__PURE__ */ new Uint8Array(0);
	let formatKnown = false;
	const emitPcm = (chunk) => {
		const merged = mergeBytes(carry, chunk);
		const even = merged.byteLength - merged.byteLength % 2;
		if (even > 0) {
			onPcm(merged.subarray(0, even));
			total += even;
		}
		carry = merged.subarray(even);
	};
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (value === void 0 || value.byteLength === 0) continue;
		if (formatKnown) {
			emitPcm(value);
			continue;
		}
		pending = mergeBytes(pending, value);
		if (pending.byteLength < 12) continue;
		formatKnown = true;
		if (isWav(pending)) {
			let all = pending;
			for (;;) {
				const rest = await reader.read();
				if (rest.done) break;
				if (rest.value !== void 0 && rest.value.byteLength > 0) all = mergeBytes(all, rest.value);
			}
			const pcm = pcmFromAudioResponse(all);
			if (pcm.byteLength > 0) onPcm(pcm);
			return;
		}
		emitPcm(pending);
		pending = /* @__PURE__ */ new Uint8Array(0);
	}
	if (!formatKnown && pending.byteLength > 0) emitPcm(pending);
	if (total === 0 && carry.byteLength === 0) throw new Error("DeepSeek TTS returned empty audio");
}
function sanitizeForSpeech(text) {
	let value = text;
	value = value.replace(/```[\s\S]*?```/g, " ");
	value = value.replace(/~~~[\s\S]*?~~~/g, " ");
	value = value.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
	let hadTable = false;
	const rows = value.split("\n");
	const drop = new Array(rows.length).fill(false);
	const separatorAt = (index) => {
		const line = rows[index]?.trim() ?? "";
		return line.includes("|") && /^\|?[\s:|-]+\|[\s:|-]*$/.test(line) && line.includes("-");
	};
	const pipeAt = (index) => {
		const line = rows[index];
		return line !== void 0 && line.trim() !== "" && line.includes("|");
	};
	for (let index = 0; index < rows.length; index += 1) {
		if (!/^\|.*\|\s*$/.test((rows[index] ?? "").trim()) && !separatorAt(index)) continue;
		drop[index] = true;
		hadTable = true;
		let up = index - 1;
		while (up >= 0 && pipeAt(up)) {
			drop[up] = true;
			up -= 1;
		}
		let down = index + 1;
		while (down < rows.length && pipeAt(down)) {
			drop[down] = true;
			down += 1;
		}
	}
	value = rows.filter((_, index) => drop[index] !== true).join("\n");
	value = value.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
	value = value.replace(/<[^>]+>/g, " ");
	value = value.replace(/https?:\/\/\S+/g, " ");
	value = value.replace(/^\s{0,3}#{1,6}\s+/gm, "");
	value = value.replace(/^\s{0,3}>\s?/gm, "");
	value = value.replace(/^\s{0,3}([-*+]|\d+[.)])\s+/gm, "");
	value = value.replace(/[*_~`]/g, "");
	value = value.replace(/[ \t]+/g, " ");
	value = value.replace(/ *\n */g, "\n");
	value = value.replace(/\n{2,}/g, "\n");
	const cleaned = value.trim();
	if (cleaned === "" && hadTable) return "表格内容在屏幕上，请查看聊天区。";
	return cleaned;
}
const BREAKS = /[。！？!?；;\n]/;
/** Split long replies at sentence boundaries so each TTS request stays bounded. */
function chunkForSpeech(text, maxChars) {
	const value = text.trim();
	if (value === "") return [];
	const chunks = [];
	let rest = value;
	while (rest.length > maxChars) {
		let cut = -1;
		for (let index = Math.min(maxChars, rest.length - 1); index > 0; index -= 1) if (BREAKS.test(rest[index - 1])) {
			cut = index;
			break;
		}
		if (cut < Math.floor(maxChars / 2)) cut = maxChars;
		chunks.push(rest.slice(0, cut).trim());
		rest = rest.slice(cut).trim();
	}
	if (rest !== "") chunks.push(rest);
	return chunks.filter((chunk) => chunk !== "");
}
/** Keep the reply inside the configured speech budget without cutting the last
*  sentence in half: prefer the last sentence break in the back half. */
function truncateForSpeech(text, maxChars) {
	const value = text.trim();
	if (value.length <= maxChars) return value;
	const head = value.slice(0, maxChars);
	for (let index = head.length - 1; index >= Math.floor(maxChars / 2); index -= 1) if (BREAKS.test(head[index - 1])) return head.slice(0, index).trim();
	return head.trim();
}
// src/session.ts
const MAX_SPEECH_MS = 12e4;
const PCM_BYTES_PER_MS = 48;
const SEGMENT_FADE_BYTES = Math.round(384);
const VOICE_SEGMENT_CHARS = 240;
function messageOf$1(error) {
	return error instanceof Error ? error.message : String(error);
}
function isAbort(error) {
	return error instanceof Error && error.name === "AbortError";
}
function joinPcm(a, b) {
	if (a.byteLength === 0) return b;
	if (b.byteLength === 0) return a;
	const out = new Uint8Array(a.byteLength + b.byteLength);
	out.set(a, 0);
	out.set(b, a.byteLength);
	return out;
}
/** Linear fade to zero over the final samples of one TTS segment. */
function fadeOutPcm(input) {
	const out = input.slice();
	const samples = Math.floor(out.byteLength / 2);
	const fade = Math.min(Math.floor(SEGMENT_FADE_BYTES / 2), samples);
	if (fade <= 0) return out;
	const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
	for (let i = 0; i < fade; i += 1) {
		const index = (samples - fade + i) * 2;
		const value = view.getInt16(index, true);
		view.setInt16(index, Math.round(value * (i / fade)), true);
	}
	return out;
}
function isEmptySpeech(error) {
	return /No readable text|no_content/i.test(messageOf$1(error));
}
function abortError() {
	const error = /* @__PURE__ */ new Error("aborted");
	error.name = "AbortError";
	return error;
}
function waitFor(ms, signal) {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		const timer = setTimeout(resolve, ms);
		signal.addEventListener("abort", () => {
			clearTimeout(timer);
			resolve();
		}, { once: true });
	});
}
var CompanionSession = class {
	config;
	sessionId;
	publish;
	publishPcm;
	phase = "idle";
	enabled = false;
	mode = "vidu";
	speaking = false;
	thinking = false;
	error = null;
	billed = null;
	rtc = null;
	stream;
	liveId;
	connectPromise;
	connectAbort;
	currentAbort;
	generation = 0;
	pumping = false;
	watchers = 0;
	disposed = false;
	queue = [];
	pendingUserText;
	constructor(config, sessionId, publish, publishPcm) {
		this.config = config;
		this.sessionId = sessionId;
		this.publish = publish;
		this.publishPcm = publishPcm;
	}
	get voiceReady() {
		return hasSpeech(this.config);
	}
	get viduReady() {
		return hasAvatar(this.config);
	}
	get configured() {
		return this.voiceReady;
	}
	get watcherCount() {
		return this.watchers;
	}
	setWatchers(count) {
		this.watchers = Math.max(0, count);
		if (this.watchers === 0) {
			this.queue = [];
			this.interrupt();
		}
	}
	state() {
		return {
			sessionId: this.sessionId,
			configured: this.voiceReady || this.viduReady,
			voiceReady: this.voiceReady,
			viduReady: this.viduReady,
			mode: this.enabled ? this.mode : null,
			phase: this.phase,
			speaking: this.speaking,
			thinking: this.thinking,
			voiceId: this.config.voiceId,
			rtc: this.rtc,
			billed: this.billed,
			error: this.error
		};
	}
	/** Republish after a live configuration change. */
	refresh() {
		this.publish(this.state());
	}
	enqueue(rawText) {
		if (this.disposed || !this.voiceReady || !this.enabled) return;
		const text = truncateForSpeech(sanitizeForSpeech(rawText), this.config.maxSpeakChars);
		if (text === "") {
			if (this.thinking) {
				this.thinking = false;
				this.publish(this.state());
			}
			return;
		}
		this.error = null;
		if (this.speaking || this.queue.length > 0) this.interrupt();
		this.queue.push({ text });
		this.pump();
	}
	async connect(mode = "vidu") {
		if (this.disposed) {
			this.publish(this.state());
			return;
		}
		if (!this.voiceReady) throw new Error("DeepSeek TTS is not configured");
		if (mode === "vidu" && !this.viduReady) throw new Error("Vidu is not configured");
		this.mode = mode;
		this.enabled = true;
		this.error = null;
		this.billed = null;
		this.thinking = false;
		if (mode === "voice") {
			if (this.stream !== void 0) {
				const stream = this.stream;
				this.stream = void 0;
				this.liveId = void 0;
				stream.hangup();
			}
			this.rtc = null;
			this.phase = "live";
			this.publish(this.state());
			return;
		}
		try {
			await this.ensureLive();
			this.publish(this.state());
		} catch (error) {
			if (isAbort(error)) {
				if (this.phase === "connecting") {
					this.phase = "idle";
					this.enabled = false;
					this.publish(this.state());
				}
				return;
			}
			this.enabled = false;
			this.phase = "idle";
			this.error = messageOf$1(error).slice(0, 300);
			this.publish(this.state());
		}
	}
	/** The user transcript is held until the reply starts, matching the Vidu
	*  reference flow: type=9 immediately before type=10 + PCM. */
	userSaid(text) {
		const value = text.trim();
		if (value === "") return;
		this.pendingUserText = value.slice(0, 2e3);
		this.interrupt();
		if (this.enabled && !this.disposed) {
			this.thinking = true;
			this.publish(this.state());
		}
	}
	interrupt() {
		this.generation += 1;
		this.currentAbort?.abort();
		this.currentAbort = void 0;
		this.queue = [];
		this.publishPcm?.(null);
		this.thinking = false;
		if (this.speaking) {
			this.speaking = false;
			this.publish(this.state());
		}
		this.stream?.interrupt();
	}
	async hangup(reason) {
		this.generation += 1;
		this.currentAbort?.abort();
		this.currentAbort = void 0;
		this.connectAbort?.abort();
		this.connectAbort = void 0;
		this.queue = [];
		this.enabled = false;
		this.pendingUserText = void 0;
		this.publishPcm?.(null);
		const stream = this.stream;
		const liveId = this.liveId;
		this.stream = void 0;
		this.liveId = void 0;
		this.rtc = null;
		this.speaking = false;
		this.thinking = false;
		this.phase = "idle";
		this.publish(this.state());
		stream?.hangup();
		if (reason !== "muted" && reason !== "disposed" && liveId !== void 0 && this.viduReady) try {
			const seconds = await readBilling(this.config, liveId, AbortSignal.timeout(5e3));
			if (seconds !== void 0) {
				this.billed = seconds;
				this.publish(this.state());
			}
		} catch {}
	}
	async dispose() {
		if (this.disposed) return;
		this.disposed = true;
		this.watchers = 0;
		await this.hangup("disposed");
	}
	async pump() {
		if (this.pumping || this.disposed) return;
		this.pumping = true;
		try {
			while (this.queue.length > 0 && !this.disposed) {
				if (!this.enabled) {
					this.queue = [];
					break;
				}
				const job = this.queue.shift();
				if (job === void 0) break;
				const generation = this.generation;
				const abort = new AbortController();
				this.currentAbort = abort;
				try {
					if (this.mode === "voice") {
						if (this.publishPcm === void 0) throw new Error("PCM playback is not available");
						await this.speakStream(job.text, abort.signal, generation);
						if (generation !== this.generation) continue;
						this.speaking = false;
						this.publish(this.state());
						continue;
					}
					const live = await this.ensureLive();
					if (generation !== this.generation || !this.enabled) continue;
					await this.speakVidu(live, job.text, abort.signal, generation);
					if (generation !== this.generation) continue;
					this.speaking = false;
					this.publish(this.state());
				} catch (error) {
					if (isAbort(error) || generation !== this.generation) continue;
					this.speaking = false;
					this.thinking = false;
					this.error = messageOf$1(error).slice(0, 300);
					if (this.mode === "voice" && this.enabled) {
						this.queue = [];
						this.publish(this.state());
						break;
					}
					this.phase = this.stream === void 0 ? "idle" : this.phase;
					this.publish(this.state());
					await this.hangup("error");
					break;
				} finally {
					if (this.currentAbort === abort) this.currentAbort = void 0;
				}
			}
		} finally {
			this.pumping = false;
		}
	}
	async ensureLive() {
		if (this.stream?.isReady === true) return this.stream;
		if (this.connectPromise !== void 0) return this.connectPromise;
		const abort = new AbortController();
		this.connectAbort = abort;
		const timeout = setTimeout(() => abort.abort(/* @__PURE__ */ new Error("Vidu connection timed out")), 2e4);
		timeout.unref?.();
		this.phase = "connecting";
		this.error = null;
		this.billed = null;
		this.publish(this.state());
		const promise = (async () => {
			const live = await createLive(this.config, abort.signal);
			if (abort.signal.aborted) throw abortError();
			this.liveId = live.liveId;
			this.rtc = live.rtc ?? null;
			this.publish(this.state());
			const stream = new ViduStream(live, this.config.viduApiHost, { onLost: (reason) => {
				this.lost(stream, reason);
			} });
			try {
				await stream.open(abort.signal);
			} catch (error) {
				stream.close();
				throw error;
			}
			if (abort.signal.aborted) {
				stream.close();
				throw abortError();
			}
			await stream.prime(.3, abort.signal);
			if (abort.signal.aborted) {
				stream.close();
				throw abortError();
			}
			if (!stream.isReady) {
				stream.close();
				throw new Error("Vidu stream closed during connect");
			}
			stream.startSilence();
			stream.resetBaseline();
			this.stream = stream;
			this.phase = "live";
			this.publish(this.state());
			return stream;
		})();
		this.connectPromise = promise;
		try {
			return await promise;
		} finally {
			clearTimeout(timeout);
			if (this.connectPromise === promise) this.connectPromise = void 0;
			if (this.connectAbort === abort) this.connectAbort = void 0;
		}
	}
	lost(stream, reason) {
		if (this.stream !== stream) return;
		this.stream = void 0;
		this.liveId = void 0;
		this.rtc = null;
		this.speaking = false;
		this.thinking = false;
		this.enabled = false;
		this.phase = "idle";
		this.error = reason;
		this.publishPcm?.(null);
		this.currentAbort?.abort();
		this.currentAbort = void 0;
		this.publish(this.state());
	}
	/** Voice mode forwards PCM to the browser as it arrives. The browser queues
	*  it with Web Audio, so playback can start before the full reply is
	*  synthesized. Each HTTP request is still sentence-sized, matching the
	*  official read-aloud pacing and avoiding one huge TTS body. */
	async speakStream(text, signal, generation) {
		const chunks = chunkForSpeech(text, VOICE_SEGMENT_CHARS);
		let started = false;
		let playbackStart = 0;
		let spokenBytes = 0;
		for (const chunk of chunks) {
			let tail = /* @__PURE__ */ new Uint8Array(0);
			const emit = (pcm) => {
				if (signal.aborted || generation !== this.generation) return;
				if (pcm.byteLength === 0) return;
				const remaining = MAX_SPEECH_MS * PCM_BYTES_PER_MS - spokenBytes;
				if (remaining <= 0) return;
				const capped = pcm.byteLength > remaining ? pcm.subarray(0, remaining) : pcm;
				if (capped.byteLength === 0) return;
				spokenBytes += capped.byteLength;
				if (!started) {
					started = true;
					playbackStart = Date.now();
					this.speaking = true;
					this.thinking = false;
					this.error = null;
					this.publish(this.state());
				}
				this.publishPcm?.({ pcm: capped });
			};
			const feed = (pcm, end) => {
				const data = tail.byteLength > 0 ? joinPcm(tail, pcm) : pcm;
				tail = /* @__PURE__ */ new Uint8Array(0);
				if (data.byteLength === 0) return;
				if (end) {
					emit(fadeOutPcm(data));
					return;
				}
				const keep = Math.min(SEGMENT_FADE_BYTES, data.byteLength);
				const body = data.subarray(0, data.byteLength - keep);
				tail = data.slice(data.byteLength - keep);
				if (body.byteLength > 0) emit(body);
			};
			try {
				await streamSynthesize({
					apiKey: this.config.deepseekApiKey,
					text: chunk,
					voiceId: this.config.voiceId,
					url: this.config.deepseekTtsUrl,
					signal
				}, (pcm) => {
					feed(pcm, false);
				});
				feed(/* @__PURE__ */ new Uint8Array(0), true);
			} catch (error) {
				if (isEmptySpeech(error)) continue;
				throw error;
			}
			if (signal.aborted || generation !== this.generation) return;
			if (spokenBytes >= MAX_SPEECH_MS * PCM_BYTES_PER_MS) break;
		}
		if (!started) throw new Error("DeepSeek TTS produced no audio");
		const durationMs = Math.ceil(spokenBytes / PCM_BYTES_PER_MS) + 300;
		await waitFor(Math.max(0, durationMs - (Date.now() - playbackStart)), signal);
	}
	/** Vidu input is streamed: type 9/10 first, then PCM as each TTS chunk
	*  arrives. The stream paces frames at 20 ms and pads the final frame. */
	async speakVidu(stream, text, signal, generation) {
		const userText = this.pendingUserText;
		this.pendingUserText = void 0;
		this.speaking = true;
		this.thinking = false;
		this.error = null;
		this.publish(this.state());
		await stream.beginSpeech(text, signal, userText);
		let spokenBytes = 0;
		for (const chunk of chunkForSpeech(text, VOICE_SEGMENT_CHARS)) {
			try {
				await streamSynthesize({
					apiKey: this.config.deepseekApiKey,
					text: chunk,
					voiceId: this.config.voiceId,
					url: this.config.deepseekTtsUrl,
					signal
				}, (pcm) => {
					if (signal.aborted || generation !== this.generation) return;
					const remaining = MAX_SPEECH_MS * PCM_BYTES_PER_MS - spokenBytes;
					if (remaining <= 0 || pcm.byteLength === 0) return;
					const capped = pcm.byteLength > remaining ? pcm.subarray(0, remaining) : pcm;
					if (capped.byteLength === 0) return;
					spokenBytes += capped.byteLength;
					stream.pushPcm(capped);
				});
			} catch (error) {
				if (isEmptySpeech(error)) continue;
				throw error;
			}
			if (signal.aborted || generation !== this.generation) return;
			if (spokenBytes >= MAX_SPEECH_MS * PCM_BYTES_PER_MS) break;
		}
		if (spokenBytes === 0) {
			stream.interrupt();
			throw new Error("DeepSeek TTS produced no audio");
		}
		await stream.endSpeech(signal);
	}
};
// src/media.ts
async function resolveFile(requireFile) {
	const resolved = await requireFile();
	if (resolved === void 0) return void 0;
	const info = await stat(resolved.path);
	if (!info.isFile()) return void 0;
	return {
		path: resolved.path,
		size: info.size
	};
}
function parseRange(header, size) {
	if (header === void 0) return void 0;
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (match === null) return void 0;
	const startText = match[1] ?? "";
	const endText = match[2] ?? "";
	if (startText === "" && endText === "") return void 0;
	if (startText === "") {
		const suffix = Number(endText);
		if (!Number.isFinite(suffix) || suffix <= 0) return void 0;
		return {
			start: Math.max(0, size - suffix),
			end: size - 1
		};
	}
	const start = Number(startText);
	if (!Number.isFinite(start) || start < 0 || start >= size) return void 0;
	const end = endText === "" ? size - 1 : Math.min(size - 1, Number(endText));
	if (!Number.isFinite(end) || end < start) return void 0;
	return {
		start,
		end
	};
}
async function serveFile(req, res, headers, requireFile) {
	if (req.method !== "GET" && req.method !== "HEAD") {
		res.writeHead(405, {
			allow: "GET, HEAD",
			"content-type": "text/plain; charset=utf-8"
		});
		res.end("method not allowed\n");
		return;
	}
	const file = await resolveFile(requireFile);
	if (file === void 0) {
		res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
		res.end("not found\n");
		return;
	}
	const range = parseRange(req.headers.range, file.size);
	if (range === void 0) {
		res.writeHead(200, {
			...headers,
			"content-length": String(file.size),
			"accept-ranges": "bytes"
		});
		if (req.method === "HEAD") {
			res.end();
			return;
		}
		createReadStream(file.path).on("error", () => {
			res.destroy();
		}).pipe(res);
		return;
	}
	const length = range.end - range.start + 1;
	res.writeHead(206, {
		...headers,
		"content-range": `bytes ${range.start}-${range.end}/${file.size}`,
		"content-length": String(length),
		"accept-ranges": "bytes"
	});
	if (req.method === "HEAD") {
		res.end();
		return;
	}
	createReadStream(file.path, {
		start: range.start,
		end: range.end
	}).on("error", () => {
		res.destroy();
	}).pipe(res);
}
// src/index.ts
const name = "noesia";
const Config = Schema.object({
	viduApiKey: Schema.string().default("").description("Vidu API key, for the component avatar session.").volatile(),
	deepseekApiKey: Schema.string().default("").description("DeepSeek API key, used only for TTS.").volatile(),
	voiceId: Schema.string().default("stella").description("DeepSeek TTS voice: stella or tide.").volatile(),
	maxSpeakChars: Schema.number().default(4e3).min(200).max(8e3).description("Maximum characters read from one assistant reply.").volatile(),
	viduModel: Schema.string().default("vidu-s2").description("Vidu component model.").volatile(),
	viduApiHost: Schema.string().default("https://api.vidu.cn").description("Vidu API host.").volatile(),
	deepseekTtsUrl: Schema.string().default("https://api.deepseek.com/v1/tools/tts").description("DeepSeek TTS endpoint.").volatile()
});
const inject = ["webServer", "connection"];
const BASE = "/noesia";
const EVENTS_PATH = `${BASE}/events`;
const CONTROL_PATH = `${BASE}/control`;
const STATE_PATH = `${BASE}/state`;
const MEDIA_PREFIX = `${BASE}/media`;
const EMPTY_WATCH_GRACE_MS = 1e4;
const IDLE_VIDEO = fileURLToPath(new URL("../assets/idle_video.mp4", import.meta.url));
const AVATAR_PNG = fileURLToPath(new URL("../assets/transparent/noesia_transparent.png", import.meta.url));
function rejectionOf(ctx, req, peer) {
	if (peer !== void 0) return void 0;
	try {
		const admission = ctx.connection.admit({ headers: req.headers });
		return "rejection" in admission ? admission.rejection : void 0;
	} catch {
		return 401;
	}
}
function writeJson(res, status, body) {
	const text = JSON.stringify(body);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"content-length": Buffer.byteLength(text)
	});
	res.end(text);
}
function writeRejected(res, status) {
	res.writeHead(status, {
		"content-type": "text/plain; charset=utf-8",
		"cache-control": "no-store"
	});
	res.end(status === 401 ? "unauthorized\n" : "forbidden\n");
}
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
function readBody(req, limit = 16384) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		req.on("data", (chunk) => {
			size += chunk.length;
			if (size > limit) {
				reject(/* @__PURE__ */ new Error("request body too large"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			resolve(Buffer.concat(chunks).toString("utf8"));
		});
		req.on("error", reject);
	});
}
function textOfEvent(event) {
	if (event.data?.interrupted === true) return "";
	const direct = event.data?.content;
	if (typeof direct === "string") return direct.trim();
	const blocks = Array.isArray(direct) ? direct : event.data?.message?.content;
	if (!Array.isArray(blocks)) return "";
	const parts = [];
	for (const raw of blocks) {
		if (raw === null || typeof raw !== "object") continue;
		const block = raw;
		if ((typeof block.type === "string" ? block.type : typeof block.kind === "string" ? block.kind : "") !== "text") continue;
		const text = block.text;
		if (typeof text === "string" && text.trim() !== "") parts.push(text);
	}
	return parts.join("\n").trim();
}
function apply(ctx, rawConfig) {
	const config = normalizeConfig(rawConfig);
	if (!hasSpeech(config)) console.warn("[noesia] DeepSeek API key 未配置：数字人保持待机，不建立会话、不出声");
	else if (!hasAvatar(config)) console.warn("[noesia] Vidu API key 未配置：数字人不可用，仍可使用语音模式");
	const sessions = /* @__PURE__ */ new Map();
	const watchers = /* @__PURE__ */ new Map();
	const disposeTimers = /* @__PURE__ */ new Map();
	const sendEvent = (sessionId, event, payload) => {
		const peers = watchers.get(sessionId);
		if (peers === void 0 || peers.size === 0) return;
		const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
		for (const peer of [...peers]) try {
			peer.write(frame);
		} catch {
			peers.delete(peer);
		}
	};
	const broadcast = (sessionId, state) => {
		sendEvent(sessionId, "state", state);
	};
	const publishPcm = (sessionId, chunk) => {
		if (chunk === null) {
			sendEvent(sessionId, "pcm", { stop: true });
			return;
		}
		sendEvent(sessionId, "pcm", { pcm: Buffer.from(chunk.pcm).toString("base64") });
	};
	const disposeWhenUnwatched = (sessionId) => {
		if ((watchers.get(sessionId)?.size ?? 0) > 0) return;
		const existing = disposeTimers.get(sessionId);
		if (existing !== void 0) clearTimeout(existing);
		const pending = setTimeout(() => {
			disposeTimers.delete(sessionId);
			if ((watchers.get(sessionId)?.size ?? 0) > 0) return;
			const session = sessions.get(sessionId);
			if (session === void 0) return;
			session.dispose();
			watchers.delete(sessionId);
			sessions.delete(sessionId);
		}, EMPTY_WATCH_GRACE_MS);
		pending.unref?.();
		disposeTimers.set(sessionId, pending);
	};
	const createSession = (sessionId) => {
		const existing = sessions.get(sessionId);
		if (existing !== void 0) return existing;
		const created = new CompanionSession(config, sessionId, (state) => {
			broadcast(sessionId, state);
		}, (chunk) => {
			publishPcm(sessionId, chunk);
		});
		sessions.set(sessionId, created);
		const timer = disposeTimers.get(sessionId);
		if (timer !== void 0) {
			clearTimeout(timer);
			disposeTimers.delete(sessionId);
		}
		disposeWhenUnwatched(sessionId);
		return created;
	};
	const watch = (sessionId, res) => {
		const session = createSession(sessionId);
		let peers = watchers.get(sessionId);
		if (peers === void 0) {
			peers = /* @__PURE__ */ new Set();
			watchers.set(sessionId, peers);
		}
		peers.add(res);
		session.setWatchers(peers.size);
		const timer = disposeTimers.get(sessionId);
		if (timer !== void 0) {
			clearTimeout(timer);
			disposeTimers.delete(sessionId);
		}
		return () => {
			peers?.delete(res);
			session.setWatchers(peers?.size ?? 0);
			if ((peers?.size ?? 0) === 0) disposeWhenUnwatched(sessionId);
		};
	};
	const register = (route) => ctx.webServer.register(route);
	ctx.effect(() => register({
		kind: "exact",
		path: EVENTS_PATH,
		handler: (req, res, peer) => {
			const rejection = rejectionOf(ctx, req, peer);
			if (rejection !== void 0) {
				writeRejected(res, rejection);
				return;
			}
			if (req.method !== "GET") {
				writeJson(res, 405, { error: "method not allowed" });
				return;
			}
			const sessionId = new URL(req.url ?? EVENTS_PATH, "http://localhost").searchParams.get("session") ?? "";
			if (sessionId === "") {
				writeJson(res, 400, { error: "session is required" });
				return;
			}
			res.writeHead(200, {
				"content-type": "text/event-stream; charset=utf-8",
				"cache-control": "no-store",
				connection: "keep-alive",
				"x-accel-buffering": "no"
			});
			res.write("retry: 3000\n\n");
			const detach = watch(sessionId, res);
			const session = sessions.get(sessionId);
			if (session !== void 0) res.write(`event: state\ndata: ${JSON.stringify(session.state())}\n\n`);
			const keepAlive = setInterval(() => {
				try {
					res.write(": ping\n\n");
				} catch {}
			}, 15e3);
			keepAlive.unref?.();
			let closed = false;
			const close = () => {
				if (closed) return;
				closed = true;
				clearInterval(keepAlive);
				detach();
			};
			req.on("close", close);
			res.on("close", close);
			res.on("error", close);
		}
	}));
	ctx.effect(() => register({
		kind: "exact",
		path: CONTROL_PATH,
		handler: (req, res, peer) => {
			const rejection = rejectionOf(ctx, req, peer);
			if (rejection !== void 0) {
				writeRejected(res, rejection);
				return;
			}
			if (req.method !== "POST") {
				writeJson(res, 405, { error: "method not allowed" });
				return;
			}
			(async () => {
				let body;
				try {
					const raw = await readBody(req);
					const parsed = JSON.parse(raw);
					body = parsed !== null && typeof parsed === "object" ? parsed : {};
				} catch (error) {
					writeJson(res, 400, { error: messageOf(error) });
					return;
				}
				const sessionId = typeof body.session === "string" ? body.session : "";
				const action = typeof body.action === "string" ? body.action : "";
				const requestedMode = body.mode;
				if (sessionId === "") {
					writeJson(res, 400, { error: "session is required" });
					return;
				}
				if (requestedMode !== void 0 && requestedMode !== "vidu" && requestedMode !== "voice") {
					writeJson(res, 400, { error: "mode must be vidu or voice" });
					return;
				}
				const mode = requestedMode === "voice" ? "voice" : "vidu";
				const session = createSession(sessionId);
				try {
					switch (action) {
						case "connect":
							await session.connect(mode);
							break;
						case "stop":
						case "hangup":
							await session.hangup(action);
							break;
						case "interrupt":
							session.interrupt();
							break;
						case "state": break;
						default:
							writeJson(res, 400, { error: `unknown action: ${action}` });
							return;
					}
					disposeWhenUnwatched(sessionId);
					writeJson(res, 200, {
						ok: true,
						state: session.state()
					});
				} catch (error) {
					disposeWhenUnwatched(sessionId);
					writeJson(res, 500, {
						ok: false,
						error: messageOf(error),
						state: session.state()
					});
				}
			})();
		}
	}));
	ctx.effect(() => register({
		kind: "exact",
		path: STATE_PATH,
		handler: (req, res, peer) => {
			const rejection = rejectionOf(ctx, req, peer);
			if (rejection !== void 0) {
				writeRejected(res, rejection);
				return;
			}
			if (req.method !== "GET" && req.method !== "HEAD") {
				writeJson(res, 405, { error: "method not allowed" });
				return;
			}
			const sessionId = new URL(req.url ?? STATE_PATH, "http://localhost").searchParams.get("session") ?? "";
			const session = sessionId === "" ? void 0 : sessions.get(sessionId);
			if (sessionId !== "" && session !== void 0) disposeWhenUnwatched(sessionId);
			writeJson(res, 200, {
				configured: hasSpeech(config),
				voiceReady: hasSpeech(config),
				viduReady: hasAvatar(config),
				voiceId: config.voiceId,
				state: session?.state() ?? null
			});
		}
	}));
	ctx.effect(() => register({
		kind: "prefix",
		path: MEDIA_PREFIX,
		handler: (req, res, peer) => {
			const rejection = rejectionOf(ctx, req, peer);
			if (rejection !== void 0) {
				writeRejected(res, rejection);
				return;
			}
			const url = new URL(req.url ?? "/", "http://localhost");
			if (url.pathname === `${MEDIA_PREFIX}/idle.mp4`) {
				serveFile(req, res, {
					"content-type": "video/mp4",
					"cache-control": "public, max-age=3600"
				}, async () => ({
					path: IDLE_VIDEO,
					size: 0
				}));
				return;
			}
			if (url.pathname === `${MEDIA_PREFIX}/avatar.png`) {
				serveFile(req, res, {
					"content-type": "image/png",
					"cache-control": "public, max-age=3600"
				}, async () => ({
					path: AVATAR_PNG,
					size: 0
				}));
				return;
			}
			res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
			res.end("not found\n");
		}
	}));
	const offEvent = (0, ctx.on)("session/event", (session, event) => {
		if (event.type === "user/message") {
			const text = textOfEvent(event);
			const current = sessions.get(session.id);
			if (text !== "") current?.userSaid(text);
			return;
		}
		if (event.type !== "assistant/message") return;
		const text = textOfEvent(event);
		if (text === "") return;
		sessions.get(session.id)?.enqueue(text);
	});
	ctx.effect(() => offEvent);
	const offSettings = (0, ctx.on)("settings/document-updated", (namespace) => {
		if (!namespace.includes("noesia")) return;
		for (const session of sessions.values()) session.refresh();
	});
	ctx.effect(() => offSettings);
	ctx.effect(() => () => {
		for (const timer of disposeTimers.values()) clearTimeout(timer);
		disposeTimers.clear();
		for (const peers of watchers.values()) for (const peer of peers) try {
			peer.end();
		} catch {}
		watchers.clear();
		for (const session of sessions.values()) session.dispose();
		sessions.clear();
	});
}
export { Config, apply, inject, name };
