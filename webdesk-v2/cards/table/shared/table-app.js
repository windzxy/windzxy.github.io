import './table-service.js';

export function mount({host, sdk}) {
  const service = window.WebDeskTableService;
  let rows = sdk.storage.get('rows', []);
  let selected = {row:0, column:0};
  host.innerHTML = `<section class="tbl-app">
    <header><b>表格工具</b><span data-meta role="status"></span><button data-clear>清空</button></header>
    <textarea aria-label="CSV 或 TSV 資料" placeholder="貼上 CSV 或 TSV…"></textarea>
    <div class="actions"><button data-command="addRow">＋ 行</button><button data-command="deleteRow">刪除行</button><button data-command="addColumn">＋ 列</button><button data-command="deleteColumn">刪除列</button><button data-command="transpose">轉置</button><button data-copy>複製 TSV</button></div>
    <div class="grid-wrap"><table aria-label="可編輯表格"></table></div>
  </section>`;
  const source = host.querySelector('textarea');
  const grid = host.querySelector('table');
  const meta = host.querySelector('[data-meta]');
  function save() { sdk.storage.set('rows', rows); }
  function syncSource() { source.value = service.serialize(rows,'\t'); }
  function render() {
    meta.textContent = `${rows.length} × ${rows[0]?.length || 0}`;
    grid.replaceChildren();
    const body = document.createElement('tbody');
    rows.slice(0,100).forEach((row,rowIndex) => {
      const tr = document.createElement('tr');
      row.forEach((value,columnIndex) => {
        const cell = document.createElement('td');
        cell.contentEditable = 'true';
        cell.textContent = value;
        cell.dataset.row = rowIndex;
        cell.dataset.column = columnIndex;
        cell.setAttribute('aria-label',`第 ${rowIndex+1} 行，第 ${columnIndex+1} 列`);
        tr.append(cell);
      });
      body.append(tr);
    });
    grid.append(body);
  }
  source.oninput = () => { rows=service.parse(source.value).rows;save();render(); };
  grid.onfocusin = event => {
    const cell=event.target.closest('td');
    if(cell)selected={row:Number(cell.dataset.row),column:Number(cell.dataset.column)};
  };
  grid.oninput = event => {
    const cell=event.target.closest('td');
    if(!cell)return;
    rows=service.setCell(rows,Number(cell.dataset.row),Number(cell.dataset.column),cell.textContent);
    save();syncSource();
  };
  host.querySelectorAll('[data-command]').forEach(button => {
    button.onclick = () => {
      const command=button.dataset.command;
      const index=command.endsWith('Row') ? selected.row : selected.column;
      rows=service[command](rows,index);
      selected={row:Math.min(selected.row,Math.max(0,rows.length-1)),column:Math.min(selected.column,Math.max(0,(rows[0]?.length||1)-1))};
      save();syncSource();render();
    };
  });
  host.querySelector('[data-clear]').onclick = () => {rows=[];save();syncSource();render();};
  host.querySelector('[data-copy]').onclick = async () => {
    const text=service.serialize(rows,'\t');
    try {await navigator.clipboard.writeText(text);sdk.notify('已複製表格');}
    catch {source.value=text;source.focus();source.select();sdk.notify('請複製已選取的表格內容');}
  };
  syncSource();render();
}
