
import crypto from 'crypto';

export class EPay {
    private config: any;

    constructor(config: any) {
        this.config = config;
    }

    // Generate Signature
    private sign(params: Record<string, any>, key: string): string {
        const sortedKeys = Object.keys(params).sort();
        let signStr = '';
        
        for (const key of sortedKeys) {
            if (params[key] !== '' && key !== 'sign' && key !== 'sign_type') {
                signStr += `${key}=${params[key]}&`;
            }
        }
        
        // Remove trailing &
        signStr = signStr.slice(0, -1);
        signStr += key;

        return crypto.createHash('md5').update(signStr).digest('hex');
    }

    // Generate Payment URL
    public async purchase(order: any, siteName: string): Promise<string> {
        // Ensure no trailing slash in domain
        const appUrl = (process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:5001').replace(/\/$/, '');
        const domain = this.config.notify_domain 
            ? this.config.notify_domain.replace(/\/$/, '') 
            : appUrl;

        const notifyUrl = `${domain}/api/payment/notify/epay`;
            
        const returnUrl = `${appUrl}/user/fund-orders`;

        const params: Record<string, any> = {
            pid: this.config.pid,
            // Per-order channel wins so the recharge dialog's 支付宝/微信支付 pills work.
            type: order.payType || this.config.pay_method || 'alipay',
            out_trade_no: order.id.toString(),
            notify_url: notifyUrl,
            return_url: returnUrl,
            name: `Recharge #${order.id}`,
            money: order.amount.toFixed(2),
            sitename: siteName.trim() || '视屿影业'
        };

        const signature = this.sign(params, this.config.key);
        const query = new URLSearchParams({ ...params, sign: signature, sign_type: 'MD5' }).toString();
        
        return `${this.config.url}submit.php?${query}`;
    }

    // Verify Callback
    public verify(params: Record<string, any>): boolean {
        const signature = this.sign(params, this.config.key);
        return signature === params.sign;
    }
}
