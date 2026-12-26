import { useEffect, useState } from 'react';
import { today } from '../lib/today';

/** 今日の日付。画面を開いたまま日をまたいでも更新する。 */
export function useToday(): string {
  const [value, setValue] = useState(today);
  useEffect(() => {
    const refresh = (): void => setValue(today());
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return value;
}
