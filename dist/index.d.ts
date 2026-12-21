export interface ActionInputs {
    token: string;
    repository: string;
    files: string;
    apiUrl: string;
    channel?: string;
    changelog?: string;
    changelogFile?: string;
    publishRelease: boolean;
    retries: number;
    cwd?: string;
    retryBaseDelayMs?: number;
    pollIntervalMs?: number;
}
export interface ActionOutputs {
    uploadedCount: number;
    releaseId?: string;
}
export declare function maskSecret(value: string): void;
export declare function setOutput(name: string, value: string): void;
export declare function parseFilePatterns(raw: string): string[];
export declare function resolveFiles(patterns: string[], cwd?: string): string[];
export declare function withRetry<T>(fn: () => Promise<T>, retries: number, baseDelayMs?: number): Promise<T>;
export declare function normalizeApiOrigin(apiUrl: string): string;
export declare function runAction(inputs: ActionInputs): Promise<ActionOutputs>;
//# sourceMappingURL=index.d.ts.map