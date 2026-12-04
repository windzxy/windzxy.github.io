export function mount({host,sdk}) {
  host.innerHTML='<button class="tbl-mini" type="button"><span class="tbl-icon">▦</span><span><b>表格工具</b><small>CSV / TSV · 轉置 · 複製</small></span></button>';
  host.firstElementChild.onclick=()=>sdk.openApp();
}
