import type { EpisodeT } from '../video/engine/schema.js';
import type { SfxIdT } from '../video/engine/sfxIds.js';

/**
 * Автоматическая расстановка звуковых эффектов по действию в кадре (CF-03.3):
 *  - смена сцены вытеснением или наездом — свист;
 *  - эффект удара — удар; вспышка — щелчок;
 *  - появление телефона или сообщения — уведомление; другого предмета — тихий щелчок;
 *  - персонаж садится за компьютер — клавиатура; идёт — шаги; устал без реплики — вздох;
 *  - Visual 2.0: вибрация предмета (params.vibrate) — вибрация телефона; уведомление на экране телефона — сигнал
 *    уведомления (срочное — с вибрацией); будильник — вибрация и звонок; «Не беспокоить» — щелчок; набор текста — клавиатура;
 *  - явные эффекты сцены (scene.sfx) добавляются как есть.
 * Громкость каждого эффекта — относительная (дБ); общая громкость эффектов задаётся отдельно (AUDIO_SFX_GAIN_DB).
 */

export interface SfxCue {
  id: SfxIdT;
  /** Абсолютное время в ролике, с. */
  atSec: number;
  gainDb: number;
  reason: string;
}

const DEFAULT_GAIN: Record<SfxIdT, number> = {
  notification: -2,
  phone_vibrate: -2,
  alarm: -4,
  keyboard: -10,
  steps: -8,
  door: -4,
  sigh: 0,
  whoosh: -8,
  impact: -3,
  pop: -10,
};

export function planSfx(ep: EpisodeT): SfxCue[] {
  const cues: SfxCue[] = [];
  let start = 0;
  ep.scenes.forEach((s, si) => {
    const add = (id: SfxIdT, t: number, reason: string, gainDb = DEFAULT_GAIN[id]) => cues.push({ id, atSec: Math.max(0, Math.round((start + t) * 1000) / 1000), gainDb, reason });
    if (si > 0 && (s.transitionIn === 'wipe' || s.transitionIn === 'zoom' || s.transitionIn === 'whip' || s.transitionIn === 'spin' || s.transitionIn === 'iris')) add('whoosh', 0, `переход ${s.transitionIn}`);
    if (si > 0 && s.transitionIn === 'smash') add('impact', 0, 'переход smash', DEFAULT_GAIN.impact - 2);
    // GENNADY 3.1: гэги — короткие комедийные акценты (не громче речи)
    for (const g of s.gags ?? []) {
      if (g.type === 'giantDrop' || g.type === 'weight') {
        add('whoosh', g.t, `гэг ${g.type}: падение`, -10);
        add('impact', g.t + 0.3, `гэг ${g.type}: удар`);
      } else if (g.type === 'inflateHead' || g.type === 'bigBulb' || g.type === 'jawDrop') add('pop', g.t, `гэг ${g.type}`, -6);
      else if (g.type === 'shrink' || g.type === 'wingedMoney') add('whoosh', g.t, `гэг ${g.type}`, -10);
      else if (g.type === 'steam') add('sigh', g.t, 'гэг: пар из ушей', -6);
      else add('pop', g.t, `гэг ${g.type}`, -12);
    }
    for (const e of s.effects) add(e.type === 'impact' ? 'impact' : 'pop', e.t, `эффект ${e.type}`);
    for (const p of s.props) {
      if (p.appear.anim === 'none' && p.appear.t === 0) continue;
      if (p.type === 'phone' || p.type === 'message') add('notification', p.appear.t, `появился предмет ${p.type}`);
      else add('pop', p.appear.t, `появился предмет ${p.type}`);
    }
    for (const p of s.props) for (const v of p.params.vibrate ?? []) add('phone_vibrate', v, `вибрирует ${p.type}`);
    for (const sc of s.screens ?? []) {
      for (const v of sc.vibrate ?? []) add('phone_vibrate', v, 'вибрация на экране');
      for (const it of sc.items) {
        if (it.kind === 'msg') add('notification', it.t, `уведомление «${it.text.slice(0, 20)}»`);
        else if (it.kind === 'urgent') {
          add('notification', it.t, `срочное «${it.text.slice(0, 20)}»`);
          if (sc.kind === 'phone') add('phone_vibrate', it.t, 'вибрация при срочном', DEFAULT_GAIN.phone_vibrate - 4);
        } else if (it.kind === 'alarm') {
          add('phone_vibrate', it.t - 0.1, 'вибрация будильника');
          add('alarm', it.t, 'будильник');
        } else if (it.kind === 'dnd') add('pop', it.t + 0.2, 'включён «Не беспокоить»', -6);
        else if (it.kind === 'typing') add('keyboard', it.t, 'набор текста');
      }
    }
    // GENNADY 3.0: графические блоки — короткие акценты, не громче речи
    for (const b of s.blocks ?? []) {
      if (b.type === 'stamp') add('impact', b.t, `штамп «${b.text ?? ''}»`, DEFAULT_GAIN.impact - 2);
      else if (b.type === 'callout') for (const it of b.items) add('pop', it.t, it.accent ? 'призыв: ключевое действие' : 'призыв: строка', it.accent ? -4 : -10);
      else if (b.type === 'headline') add('whoosh', b.t, 'заголовок', -12);
      else if (b.type === 'bigNumber' || b.type === 'timer' || b.type === 'beforeAfter') add('pop', b.t, b.type, -8);
      for (const h of b.highlight) add('pop', h.t, 'выделение пункта', -12);
      for (const it of b.items) {
        if (b.type === 'aiChat') add((it.label ?? '').toLowerCase() === 'ии' ? 'notification' : 'keyboard', it.t, 'ИИ-ассистент', (it.label ?? '').toLowerCase() === 'ии' ? -8 : -10);
        else if (b.type === 'icons' || b.type === 'flow' || b.type === 'beforeAfter') add('pop', it.t, `${b.type}: элемент`, -14);
        if (it.done !== undefined) add('pop', it.done, 'отметка в списке', -10);
      }
    }
    for (const a of s.actors) {
      let keyboardDone = false;
      for (const k of a.track) {
        if (k.pose === 'computer' && !keyboardDone) {
          add('keyboard', k.t + 0.2, `${a.ref} за компьютером`);
          keyboardDone = true;
        }
        if (k.walk) add('steps', k.t, `${a.ref} идёт`);
        if (k.emotion === 'tired') {
          const at = Math.max(k.t, 0.3);
          // вздох — только когда персонаж не говорит
          if (!s.lines.some((l) => at >= l.t - 0.2 && at <= l.t + l.d)) add('sigh', at, `${a.ref} устал`);
        }
      }
    }
    for (const x of s.sfx ?? []) add(x.id, x.t, 'из сценария', DEFAULT_GAIN[x.id] + (x.gainDb ?? 0));
    start += s.duration;
  });
  // одинаковые эффекты ближе 0,3 с друг к другу — один
  const out: SfxCue[] = [];
  for (const c of cues.sort((a, b) => a.atSec - b.atSec)) if (!out.some((o) => o.id === c.id && Math.abs(o.atSec - c.atSec) < 0.3)) out.push(c);
  return out;
}
