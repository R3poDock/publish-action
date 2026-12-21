import { appendFileSync, globSync, readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
class RetryableError extends Error {
    constructor(message) {
        super(message);
        this.name = 'RetryableError';
    }
}
export function maskSecret(value) {
    if (value) {
        process.stdout.write(`::add-mask::${value}\n`);
    }
}
export function setOutput(name, value) {
    const outputPath = process.env.GITHUB_OUTPUT;
    if (outputPath) {
        appendFileSync(outputPath, `${name}=${value}\n`, 'utf8');
    }
}
export function parseFilePatterns(raw) {
    return raw
        .split(/[\r\n\s]+/)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
}
export function resolveFiles(patterns, cwd = process.cwd()) {
    const resolved = new Set();
    for (const pattern of patterns) {
        const matches = globSync(pattern, { cwd });
        if (matches.length === 0) {
            const candidate = resolve(cwd, pattern);
            try {
                if (statSync(candidate).isFile()) {
                    resolved.add(candidate);
                }
            }
            catch {
                // Ignore missing single path here; total empty match check handles it below.
            }
            continue;
        }
        for (const match of matches) {
            const fullPath = resolve(cwd, match);
            try {
                if (statSync(fullPath).isFile()) {
                    resolved.add(fullPath);
                }
            }
            catch {
                // Ignore non-regular files.
            }
        }
    }
    return [...resolved].sort();
}
export async function withRetry(fn, retries, baseDelayMs = 1000) {
    let attempt = 0;
    for (;;) {
        try {
            return await fn();
        }
        catch (err) {
            const shouldRetry = err instanceof RetryableError || err instanceof TypeError;
            if (!shouldRetry || attempt >= retries) {
                throw err;
            }
            attempt += 1;
            await sleep(baseDelayMs * Math.pow(2, attempt - 1));
        }
    }
}
export function normalizeApiOrigin(apiUrl) {
    return apiUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}
async function apiRequest(apiUrl, token, path, init = {}, retries = 3, retryBaseDelayMs = 1000) {
    const base = normalizeApiOrigin(apiUrl);
    return withRetry(async () => {
        const headers = new Headers(init.headers);
        headers.set('Authorization', `Bearer ${token}`);
        if (init.body && !headers.has('Content-Type') && typeof init.body === 'string') {
            headers.set('Content-Type', 'application/json');
        }
        const res = await fetch(`${base}${path}`, {
            ...init,
            headers
        });
        if (res.status === 429 || res.status >= 500) {
            const text = await res.text();
            throw new RetryableError(`API ${res.status} on ${path}: ${text}`);
        }
        if (!res.ok) {
            const text = await res.text();
            throw new Error(`API ${res.status} on ${path}: ${text}`);
        }
        if (res.status === 204) {
            return undefined;
        }
        return (await res.json());
    }, retries, retryBaseDelayMs);
}
async function pollUntil(check, pollIntervalMs, timeoutMs = 120_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const result = await check();
        if (result.done) {
            return result.value;
        }
        if (Date.now() >= deadline) {
            throw new Error('Timed out waiting for async operation to complete');
        }
        await sleep(pollIntervalMs);
    }
}
export async function runAction(inputs) {
    maskSecret(inputs.token);
    const [orgSlug, repoSlug, ...rest] = inputs.repository.split('/').map((s) => s.trim());
    if (!orgSlug || !repoSlug || rest.length > 0) {
        throw new Error(`Invalid repository "${inputs.repository}". Expected <org-slug>/<repo-slug>.`);
    }
    const patterns = parseFilePatterns(inputs.files);
    if (patterns.length === 0) {
        throw new Error('Input "files" did not contain any file paths or glob patterns.');
    }
    const files = resolveFiles(patterns, inputs.cwd);
    if (files.length === 0) {
        throw new Error(`No files matched patterns: ${patterns.join(', ')}`);
    }
    const retryDelay = inputs.retryBaseDelayMs ?? 1000;
    const pollInterval = inputs.pollIntervalMs ?? 500;
    const resolvedChangelog = inputs.changelog?.trim() || undefined;
    const finalChangelog = inputs.changelogFile
        ? readFileSync(resolve(inputs.cwd ?? process.cwd(), inputs.changelogFile), 'utf8').trim() ||
            undefined
        : resolvedChangelog;
    const orgs = await apiRequest(inputs.apiUrl, inputs.token, '/v1/organizations', {}, inputs.retries, retryDelay);
    const org = orgs.find((item) => item.slug === orgSlug);
    if (!org) {
        throw new Error(`Organization "${orgSlug}" not found or inaccessible.`);
    }
    const repos = await apiRequest(inputs.apiUrl, inputs.token, `/v1/organizations/${org.id}/repositories`, {}, inputs.retries, retryDelay);
    const repo = repos.find((item) => item.slug === repoSlug);
    if (!repo) {
        throw new Error(`Repository "${inputs.repository}" not found.`);
    }
    let distributionId;
    if (inputs.channel) {
        const dists = await apiRequest(inputs.apiUrl, inputs.token, `/v1/repositories/${repo.id}/distributions`, {}, inputs.retries, retryDelay);
        const matched = dists.find((d) => d.name === inputs.channel);
        if (!matched) {
            throw new Error(`Channel/distribution "${inputs.channel}" not found on ${inputs.repository}.`);
        }
        distributionId = matched.id;
    }
    for (const filePath of files) {
        const filename = basename(filePath);
        const bytes = readFileSync(filePath);
        const session = await apiRequest(inputs.apiUrl, inputs.token, `/v1/repositories/${repo.id}/packages/upload`, {
            method: 'POST',
            body: JSON.stringify({ filename, sizeBytes: bytes.byteLength })
        }, inputs.retries, retryDelay);
        const base = normalizeApiOrigin(inputs.apiUrl);
        await withRetry(async () => {
            const res = await fetch(`${base}${session.uploadPath}`, {
                method: 'PUT',
                headers: {
                    Authorization: `Bearer ${inputs.token}`,
                    'Content-Type': 'application/octet-stream'
                },
                body: bytes
            });
            if (res.status === 429 || res.status >= 500) {
                throw new RetryableError(`Upload PUT failed with ${res.status}`);
            }
            if (!res.ok) {
                throw new Error(`Upload PUT failed with ${res.status}: ${await res.text()}`);
            }
        }, inputs.retries, retryDelay);
        await apiRequest(inputs.apiUrl, inputs.token, `/v1/repositories/${repo.id}/packages/upload/complete`, {
            method: 'POST',
            body: JSON.stringify({
                uploadId: session.uploadId,
                ...(distributionId ? { distributionId } : {})
            })
        }, inputs.retries, retryDelay);
        let completedVersionId;
        await pollUntil(async () => {
            const upload = await apiRequest(inputs.apiUrl, inputs.token, `/v1/uploads/${session.uploadId}`, {}, inputs.retries, retryDelay);
            if (upload.status === 'failed') {
                throw new Error(`Package processing failed for ${filename}: ${upload.errorMessage ?? 'unknown error'}`);
            }
            if (upload.status === 'completed') {
                completedVersionId = upload.packageVersionId ?? undefined;
            }
            return { done: upload.status === 'completed' };
        }, pollInterval);
        if (finalChangelog && completedVersionId) {
            await apiRequest(inputs.apiUrl, inputs.token, `/v1/package-versions/${completedVersionId}`, {
                method: 'PATCH',
                body: JSON.stringify({ changelog: finalChangelog })
            }, inputs.retries, retryDelay);
        }
        process.stdout.write(`Uploaded and processed ${filename}\n`);
    }
    let releaseId;
    if (inputs.publishRelease) {
        const publishPayload = {
            ...(distributionId ? { distributionId } : {}),
            ...(finalChangelog ? { changelog: finalChangelog } : {})
        };
        const published = await apiRequest(inputs.apiUrl, inputs.token, `/v1/repositories/${repo.id}/releases/publish`, {
            method: 'POST',
            body: JSON.stringify(publishPayload)
        }, inputs.retries, retryDelay);
        const targetReleases = published.releases && published.releases.length > 0
            ? published.releases.map((r) => r.release)
            : [published.release];
        releaseId = targetReleases[0]?.id;
        for (const target of targetReleases) {
            await pollUntil(async () => {
                const rel = await apiRequest(inputs.apiUrl, inputs.token, `/v1/releases/${target.id}`, {}, inputs.retries, retryDelay);
                if (rel.status === 'failed') {
                    throw new Error(`Release publishing failed for ${target.id}`);
                }
                return { done: rel.status === 'published' };
            }, pollInterval);
            process.stdout.write(`Published release ${target.id}\n`);
        }
    }
    setOutput('uploaded-count', String(files.length));
    if (releaseId) {
        setOutput('release-id', releaseId);
    }
    return {
        uploadedCount: files.length,
        ...(releaseId ? { releaseId } : {})
    };
}
function getInput(name, required = false) {
    const envKey = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
    const value = (process.env[envKey] ?? '').trim();
    if (required && !value) {
        throw new Error(`Input required and not supplied: ${name}`);
    }
    return value;
}
async function main() {
    const token = getInput('token', true);
    const repository = getInput('repository', true);
    const files = getInput('files', true);
    const apiUrl = getInput('api-url') || 'https://api-repodock.baguse.my.id';
    const channel = getInput('channel') || undefined;
    const changelog = getInput('changelog') || undefined;
    const changelogFile = getInput('changelog-file') || undefined;
    const publishReleaseRaw = getInput('publish-release') || 'true';
    const retriesRaw = getInput('retries') || '3';
    await runAction({
        token,
        repository,
        files,
        apiUrl,
        ...(channel ? { channel } : {}),
        ...(changelog ? { changelog } : {}),
        ...(changelogFile ? { changelogFile } : {}),
        publishRelease: publishReleaseRaw.toLowerCase() !== 'false',
        retries: Math.max(0, Number.parseInt(retriesRaw, 10) || 0)
    });
}
const isEntrypoint = typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
    main().catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        process.stdout.write(`::error::${message}\n`);
        process.exit(1);
    });
}
//# sourceMappingURL=index.js.map