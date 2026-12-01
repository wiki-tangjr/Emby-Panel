
import fs from 'fs';
import path from 'path';

export interface BackupConfig {
    enabled: boolean;
    intervalHours: number;
    maxBackups: number;
    lastBackup?: string;
}

const RUNTIME_CONFIG_DIR = process.env.PANEL_CONFIG_DIR
    ? path.resolve(process.env.PANEL_CONFIG_DIR)
    : path.join(process.cwd(), 'config');
const CONFIG_PATH = path.join(RUNTIME_CONFIG_DIR, 'backup.json');

const DEFAULT_CONFIG: BackupConfig = {
    enabled: false,
    intervalHours: 24,
    maxBackups: 30
};

export function getBackupConfig(): BackupConfig {
    try {
        if (fs.existsSync(CONFIG_PATH)) {
            const data = fs.readFileSync(CONFIG_PATH, 'utf-8');
            return { ...DEFAULT_CONFIG, ...JSON.parse(data) };
        }
    } catch (e) {
        console.error('Failed to read backup config:', e);
    }
    return DEFAULT_CONFIG;
}

export function saveBackupConfig(config: Partial<BackupConfig>) {
    try {
        const current = getBackupConfig();
        const newConfig = { ...current, ...config };
        
        // Ensure directory exists
        const configDir = path.dirname(CONFIG_PATH);
        if (!fs.existsSync(configDir)) {
            fs.mkdirSync(configDir, { recursive: true });
        }

        fs.writeFileSync(CONFIG_PATH, JSON.stringify(newConfig, null, 2), 'utf-8');
        return newConfig;
    } catch (e) {
        console.error('Failed to save backup config:', e);
        throw e;
    }
}
