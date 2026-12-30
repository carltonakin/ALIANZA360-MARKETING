// Loaded only after a user chooses a file. Raw workbook bytes stay in the browser.
import { read,utils } from "xlsx";

export function readProspectFile(bytes,filename,sheet){
  if(!/\.(xlsx|xls|csv)$/i.test(filename))throw new Error("Choose an Excel (.xlsx or .xls) or CSV file.");
  if(!bytes.byteLength || bytes.byteLength>5*1024*1024)throw new Error("Choose a nonempty file up to 5 MB.");
  const csv=/\.csv$/i.test(filename);
  const source=csv?new TextDecoder("utf-8",{fatal:true}).decode(bytes).replace(/^\uFEFF/,""):bytes;
  const options={type:csv?"string":"array",raw:true,cellText:true,cellHTML:false,cellFormula:false,sheetRows:1002};
  const names=csv?["Sheet1"]:read(source,{...options,bookSheets:true}).SheetNames;
  const index=Math.max(0,names.indexOf(sheet));
  const book=read(source,{...options,sheets:index});
  const name=book.SheetNames[index];
  const selected=book.Sheets[name];
  if(!selected?.["!ref"])return {names,name,headers:[],rows:[],warning:"This worksheet is empty."};
  const range=utils.decode_range(selected["!ref"]);
  const original=utils.decode_range(selected["!fullref"]||selected["!ref"]);
  if(original.e.r>1000||range.e.c>=100)return {names,name,headers:[],rows:[],warning:"Use up to 1,000 rows plus the header and 100 columns per sheet."};
  const lines=utils.sheet_to_json(selected,{header:1,raw:false,blankrows:true,defval:""})
    .map((values,i)=>({line:range.s.r+i+1,values:values.map(value=>String(value).trim())}))
    .filter(row=>row.values.some(Boolean));
  const headers=lines.shift()?.values||[];
  return {names:csv?[name]:names,name,headers,rows:lines,warning:lines.length?"":"Add a header row and at least one prospect."};
}
