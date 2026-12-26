import { useEffect, useState } from 'react';
import { today } from '../lib/today';

/** 今日の日付。開いたまま日をまたいでも、画面へ戻ったときに更新する。 */
export function useToday(): string {
  const [value, setValue] = useState(today);
  useEffect(() => {
    const refresh = (): void => setValue(today());
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  return value;
}
