import { useState } from "react";
import { CreditCard } from "lucide-react";
import { creditAmount, storeCreditState } from "../lib/storeCredit";
import "./StoreCreditAdmin.css";

const money = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
const cash = (value) => money.format(value);

export default function StoreCreditAdmin({ customer, wallet, busy, onCredit, onPayment }) {
  const credit = storeCreditState(wallet ?? customer);
  const [limit, setLimit] = useState(null);
  const [payment, setPayment] = useState({ amount: "", reference: "" });
  const amount = creditAmount(payment.amount);
  const validPayment = amount !== null && amount <= credit.debt && payment.reference.trim().length >= 3;
  const parsedLimit = creditAmount(limit ?? credit.limit);
  const validLimit = parsedLimit !== null && parsedLimit >= credit.debt && (!credit.enabled || parsedLimit !== credit.limit);
  return <section className="portal-store-credit" aria-labelledby="portal-store-credit-title">
    <header><h3 id="portal-store-credit-title" tabIndex={-1} data-action-target><CreditCard size={17} aria-hidden="true" /> Crédito de tienda</h3><span className={"portal-status " + (credit.enabled ? "active" : "pending")}>{credit.status}</span></header>
    <dl className="portal-store-credit-totals"><div><dt>Límite</dt><dd>{cash(credit.limit)}</dd></div><div><dt>Pendiente de pago</dt><dd>{cash(credit.debt)}</dd></div><div><dt>Disponible para comprar</dt><dd>{cash(credit.available)}</dd></div></dl>
    <form className="portal-form" onSubmit={(event) => { event.preventDefault(); if (validLimit && !busy) void onCredit(customer, true, parsedLimit); }}>
      <label>Límite de crédito en MXN<input inputMode="decimal" maxLength={16} placeholder="0.00" value={limit ?? (credit.limit ? String(credit.limit) : "")} onChange={(event) => setLimit(event.target.value)} disabled={busy} /></label>
      {parsedLimit !== null && parsedLimit < credit.debt && <p className="portal-store-credit-help" role="status">El límite no puede ser menor que la deuda pendiente.</p>}
      <div className="portal-store-credit-actions">
        <button className="portal-primary-button compact" type="submit" disabled={busy || !validLimit}>{credit.enabled ? "Guardar límite" : "Habilitar crédito"}</button>
        {credit.enabled && <button className="portal-secondary-button small" type="button" disabled={busy} onClick={() => void onCredit(customer, false, null)}>Pausar crédito</button>}
      </div>
      <p className="portal-store-credit-help">El crédito no aumenta el saldo prepago. Pausarlo detiene nuevas compras a crédito, pero no borra lo que el cliente debe.</p>
    </form>
    {credit.debt > 0 && <form className="portal-form portal-store-credit-payment" onSubmit={async (event) => {
      event.preventDefault();
      if (!validPayment || busy || !window.confirm("¿Confirmas que recibiste " + cash(amount) + " de " + customer.full_name + " por transferencia?")) return;
      if (await onPayment(customer, amount, payment.reference.trim())) setPayment({ amount: "", reference: "" });
    }}>
      <div className="portal-store-credit-actions"><h4>Abonar a la deuda</h4><button className="portal-text-button" type="button" disabled={busy} onClick={() => setPayment((current) => ({ ...current, amount: credit.debt.toFixed(2) }))}>Usar importe para liquidar</button></div>
      <label>Importe del abono en MXN<input inputMode="decimal" required maxLength={16} value={payment.amount} onChange={(event) => setPayment({ ...payment, amount: event.target.value })} disabled={busy} placeholder="0.00" /></label>
      <label>Referencia bancaria comprobada<input required minLength={3} maxLength={160} value={payment.reference} onChange={(event) => setPayment({ ...payment, reference: event.target.value })} disabled={busy} placeholder="Clave de rastreo o referencia" /></label>
      {amount !== null && amount > credit.debt && <p className="portal-store-credit-help" role="status">El abono no puede superar la deuda pendiente.</p>}
      <p className="portal-store-credit-help">Registra solo transferencias que ya recibiste. El abono se aplica primero a las compras pendientes más antiguas.</p>
      <button className="portal-primary-button compact" type="submit" disabled={busy || !validPayment}>Registrar abono</button>
    </form>}
  </section>;
}
