import './alcubico-brand.css';

export const brandName = 'ALcubico';

export function AlcubicoBrand() {
  return <span className="alcubico-brand">
    <span className="alcubico-brand-mark" aria-hidden="true" />
    {brandName}
  </span>;
}
