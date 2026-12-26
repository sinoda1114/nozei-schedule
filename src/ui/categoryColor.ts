import { type TaxCategory } from '../types';

/** 税目の色。値は src/index.css の --cat-* にある（テーマごとに切り替わる）。 */
export const categoryColor = (category: TaxCategory): string => `var(--cat-${category})`;
