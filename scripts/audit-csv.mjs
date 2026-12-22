export const safeCsvCell=value=>String(value??'').replace(/^(?=\s*[=+\-@＝＋－＠]|[\t\r\n])/u,"'");
export const toAuditCsv=rows=>'\uFEFF'+rows.map(row=>row.map(v=>'"'+safeCsvCell(v).replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n';
