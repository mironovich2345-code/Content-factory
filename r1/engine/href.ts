import { staticFile } from 'remotion';
/** Ссылка на картинку ассета: data:/http(s) как есть, относительный путь — из publicDir бандла (импортированные ассеты). */
export const src = (h: string): string => (/^(data:|https?:|blob:|\/)/.test(h) ? h : staticFile(h));
