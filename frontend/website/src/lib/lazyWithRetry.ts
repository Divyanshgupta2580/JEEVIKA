import { lazy } from "react";

export function lazyWithRetry<Factory extends Parameters<typeof lazy>[0]>(
    factory: Factory
) {
    type Module = Awaited<ReturnType<Factory>>;
    return lazy<Module["default"]>(async () => {
        const pageHasBeenForceRefreshed = sessionStorage.getItem('dhaaga_chunk_retry_active');
        try {
            const module = await factory() as Module;
            sessionStorage.removeItem('dhaaga_chunk_retry_active');
            return { default: module.default };
        } catch (error) {
            console.warn('Vite dynamic chunk load error:', error);
            if (!pageHasBeenForceRefreshed) {
                sessionStorage.setItem('dhaaga_chunk_retry_active', 'true');
                window.location.reload();
                return new Promise<never>(() => {});
            }
            sessionStorage.removeItem('dhaaga_chunk_retry_active');
            throw error;
        }
    });
}
