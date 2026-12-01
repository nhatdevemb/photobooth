/** Shared client: one idempotency key per action, including transport retries. */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function uuid()
{
    if (crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
        const value = crypto.getRandomValues(new Uint8Array(1))[0] & 15;
        return (char === 'x' ? value : (value & 3) | 8).toString(16);
    });
}

export function createApiClient(getCsrf)
{
    return async function api(method, path, data = null, key = null)
    {
        const headers = { Accept: 'application/json' };
        const options = { method, headers, credentials: 'same-origin' };
        if (method !== 'GET') {
            headers['X-CSRF-Token'] = getCsrf() || '';
            headers['Idempotency-Key'] = key || uuid();
        }
        if (data instanceof FormData) {
            options.body = data;
        } else if (data instanceof File) {
            headers['Content-Type'] = 'application/zip';
            options.body = data;
        } else if (data !== null) {
            headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(data);
        }
        // A network retry reuses the same request and key, including for print and restart.
        let response;
        const attempts = method === 'GET' ? 5 : 2;
        for (let attempt = 0; attempt < attempts; attempt++) {
            try {
                response = await fetch(`/custom/api${path}`, options);
            } catch (error) {
                if (attempt === attempts - 1) throw error;
                await sleep(200 * (attempt + 1));
                continue;
            }
            if (method === 'GET' && [502, 503, 504].includes(response.status) && attempt < attempts - 1) {
                await response.body?.cancel();
                await sleep(200 * (attempt + 1));
                continue;
            }
            break;
        }
        const result = await response.json().catch(() => {
            throw Object.assign(new Error('Dịch vụ đang gián đoạn. Tải lại phiên để kiểm tra kết quả thao tác.'), { status: response.status });
        });
        if (!response.ok) {
            const error = new Error(result.error?.message || `Lỗi HTTP ${response.status}`);
            error.status = response.status;
            error.code = result.error?.code;
            throw error;
        }
        return result;
    };
}
