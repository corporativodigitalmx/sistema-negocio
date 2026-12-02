import { useEffect, useState } from "react";
import { supabase } from "../lib/supabaseClient";
import "./ClientRanking.css";

const periods = [["day", "Día"], ["week", "Semana"], ["month", "Mes"]];
const currency = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
const formatDate = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric" });

function isoDate(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function getPeriod(period, anchor) {
  const [year, month, day] = anchor.split("-").map(Number);
  const start = new Date(year, month - 1, day, 12);
  const end = new Date(start);
  if (period === "week") {
    start.setDate(start.getDate() - (start.getDay() + 6) % 7);
    end.setTime(start.getTime());
    end.setDate(start.getDate() + 6);
  } else if (period === "month") {
    start.setDate(1);
    end.setMonth(end.getMonth() + 1, 0);
  }
  return { start: isoDate(start), end: isoDate(end), label: formatDate.formatRange(start, end) };
}

export default function ClientRanking({ userId }) {
  const [period, setPeriod] = useState("month");
  const [anchor, setAnchor] = useState(() => isoDate(new Date()));
  const [result, setResult] = useState(null);
  const [retry, setRetry] = useState(0);
  const { start, end, label } = getPeriod(period, anchor);
  const key = [userId, start, end, retry].join(":");
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { data, error } = await supabase.rpc("top_clients_by_consumption", { p_start: start, p_end: end });
        if (error) throw error;
        if (active) setResult({ key, rows: data || [] });
      } catch {
        if (active) setResult({ key, error: true });
      }
    }
    void load();
    return () => { active = false; };
  }, [key, start, end]);

  const current = result?.key === key ? result : null;
  return <section className="client-ranking" aria-labelledby="client-ranking-title">
    <header>
      <div><h2 id="client-ranking-title">Top 5 clientes por consumo</h2>
        <p>Importe de ventas y trámites del periodo, pagados o pendientes.</p></div>
      <div className="client-ranking-controls">
        <div className="clients-filters" role="group" aria-label="Periodo de consumo">
          {periods.map(([value, text]) => <button key={value} type="button" aria-pressed={period === value}
            className={period === value ? "selected" : ""} onClick={() => setPeriod(value)}>{text}</button>)}
        </div>
        <label>Fecha de referencia<input type="date" value={anchor} onChange={event => {
          if (event.target.validity.valid && /^\d{4}-\d{2}-\d{2}$/.test(event.target.value)) setAnchor(event.target.value);
        }} /></label>
      </div>
    </header>
    <p className="client-ranking-range">{label}</p>
    <div aria-live="polite" aria-busy={!current}>
      {!current ? <p>Cargando consumo…</p> : current.error ? <p>No se pudo cargar el consumo. <button type="button" onClick={() => setRetry(n => n + 1)}>Reintentar</button></p>
        : current.rows.length === 0 ? <p>No hay consumo registrado en este periodo.</p>
        : <ol>{current.rows.map((row, index) => <li key={row.client_id}>
          <span className="client-ranking-position" aria-hidden="true">{index + 1}</span>
          <span className="client-ranking-name">{row.client_name}<small>{row.purchase_count} {Number(row.purchase_count) === 1 ? "compra" : "compras"}</small></span>
          <strong>{currency.format(row.total_amount)}</strong>
        </li>)}</ol>}
    </div>
  </section>;
}
