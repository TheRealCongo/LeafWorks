export const TEXT_PAGES: string[][]
export function buildTextPdf(): Promise<Uint8Array>
export function buildFormPdf(): Promise<Uint8Array>
export function buildScannedPdf(): Promise<Uint8Array>
export function buildBrokenPdf(whole: Uint8Array): Uint8Array
export function buildBigPdf(pages?: number): Promise<Uint8Array>
export function buildEncryptedPdf(password?: string): Promise<Uint8Array>
export function buildAll(): Promise<Record<string, Uint8Array>>
