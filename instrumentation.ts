
export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        // `next build` sets NODE_ENV=production too. A build should be possible
        // in CI without deployment secrets; the running server must not start
        // without them, so skip only the build phase here.
        if (process.env.NEXT_PHASE !== 'phase-production-build') {
            const { assertJwtSecretConfigured } = await import('@/lib/jwt-secret');
            assertJwtSecretConfigured();
        }

        console.log('Registering backup service...');
        const { initBackupService } = await import('@/lib/backup-scheduler');
        initBackupService();

        console.log('Registering auto-renew service...');
        const { initAutoRenewService } = await import('@/lib/auto-renew');
        initAutoRenewService();

        console.log('Registering commission service...');
        const { initCommissionService } = await import('@/lib/commission-scheduler');
        initCommissionService();

        console.log('Registering telegram notify service...');
        const { initTelegramNotifyService } = await import('@/lib/telegram-notify');
        initTelegramNotifyService();

        console.log('Registering email alert service...');
        const { initEmailAlertService } = await import('@/lib/email-alerts');
        initEmailAlertService();

        // Upstream delivery is opt-in because a local development server may
        // contain old pending tasks created while the upstream circuit breaker
        // was active. Production operators enable the worker explicitly after
        // configuring the upstream credentials; tests call the sweep directly
        // against the loopback stub.
        if (process.env.UPSTREAM_DELIVERY_WORKER_ENABLED === 'true') {
            console.log('Registering upstream delivery service...');
            const { initUpstreamDeliveryService } = await import('@/lib/upstream-delivery');
            initUpstreamDeliveryService();
        }
    }
}
