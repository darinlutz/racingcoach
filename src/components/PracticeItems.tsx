import { useLanguage } from '@/components/LanguageProvider';
import type { PracticeItem } from '@/lib/practiceItems';

export default function PracticeItems({ items }: { items: PracticeItem[] }) {
  const { t } = useLanguage();
  if (!items.length) return null;
  return (
    <section className="mt-5 border-t border-border pt-4">
      <h3 className="font-bold text-green-400">{items.length === 2 ? t.lapCompare.practiceTitle : t.lapCompare.practiceTitleOne}</h3>
      <ol className="mt-3 list-decimal space-y-3 pl-5 text-base leading-relaxed text-foreground">
        {items.map(item => (
          <li key={item.area}>
            <span className="font-semibold">{item.area}: </span>{item.text}
          </li>
        ))}
      </ol>
    </section>
  );
}
