// HeroUI v3 の Checkbox は Control と Indicator を子に置かないと四角もクリック領域も描画しない。
// 置き忘れを防ぐため、画面側は必ずこの部品を使う。
import { Checkbox } from '@heroui/react';
import { type ComponentProps, type ReactNode } from 'react';

export function CheckBox({
  children,
  ...props
}: Omit<ComponentProps<typeof Checkbox>, 'children'> & { children?: ReactNode }): ReactNode {
  return (
    <Checkbox {...props}>
      {/* 余白はタップ領域を広げるため。枠線は、既定だと明るいテーマの白い面に四角が埋もれるため。 */}
      <Checkbox.Content className="-m-2 p-2">
        <Checkbox.Control className="size-5 border-muted [border-width:1.5px]">
          <Checkbox.Indicator />
        </Checkbox.Control>
        {children}
      </Checkbox.Content>
    </Checkbox>
  );
}
