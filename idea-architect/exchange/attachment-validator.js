"use strict";

const fs=require("fs/promises");
const path=require("path");
const yauzl=require("yauzl");
const {validateIdeaArchive}=require("../archive-material-service");

function result(ok,reason=null,mediaClass="binary"){return {ok,reason,media_class:mediaClass};}
function starts(bytes,signature){return bytes.length>=signature.length&&signature.every((value,index)=>bytes[index]===value);}

function inspectOfficeZip(filePath,extension){
  return new Promise((resolve,reject)=>{
    yauzl.open(filePath,{lazyEntries:true,decodeStrings:true,validateEntrySizes:true},(error,zip)=>{
      if(error)return resolve(result(false,"attachment_container_invalid"));
      let entries=0,total=0,hasExpected=false,finished=false;
      const stop=value=>{if(finished)return;finished=true;zip.close();resolve(value);};
      zip.on("error",()=>stop(result(false,"attachment_container_invalid")));
      zip.on("entry",entry=>{
        entries+=1;total+=Number(entry.uncompressedSize||0);
        const name=String(entry.fileName||"").replace(/\\/g,"/").toLowerCase();
        if(entries>10000||total>100*1024*1024)return stop(result(false,"attachment_container_limits"));
        if(/(?:^|\/)(?:vbaproject\.bin|embeddings\/|activex\/|customui\/)/u.test(name)||/\.(?:exe|dll|js|vbs|ps1|bat|cmd|sh)$/u.test(name))return stop(result(false,"attachment_active_content"));
        if(extension===".docx"&&name==="word/document.xml")hasExpected=true;
        if(extension===".xlsx"&&name==="xl/workbook.xml")hasExpected=true;
        if(extension===".ods"&&name==="content.xml")hasExpected=true;
        zip.readEntry();
      });
      zip.on("end",()=>stop(hasExpected?result(true):result(false,"attachment_container_type_mismatch")));
      zip.readEntry();
    });
  });
}

async function validateAttachment(filePath,packagePath){
  const extension=path.posix.extname(packagePath).toLowerCase();
  if(extension===".zip"){
    try{await validateIdeaArchive(filePath);return result(true,null,"archive");}
    catch(_){return result(false,"attachment_container_invalid","archive");}
  }
  const bytes=await fs.readFile(filePath);
  if(extension===".png")return starts(bytes,[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])?result(true):result(false,"attachment_signature_invalid");
  if(extension===".jpg"||extension===".jpeg")return starts(bytes,[0xff,0xd8,0xff])&&bytes.length>=4&&bytes[bytes.length-2]===0xff&&bytes[bytes.length-1]===0xd9?result(true):result(false,"attachment_signature_invalid");
  if(extension===".webp")return bytes.length>=12&&bytes.subarray(0,4).toString("ascii")==="RIFF"&&bytes.subarray(8,12).toString("ascii")==="WEBP"?result(true):result(false,"attachment_signature_invalid");
  if(extension===".pdf"){
    if(bytes.subarray(0,5).toString("ascii")!=="%PDF-")return result(false,"attachment_signature_invalid");
    const text=bytes.toString("latin1").toLowerCase();
    return /\/(?:javascript|js|launch|embeddedfile|richmedia|3d)\b/u.test(text)?result(false,"attachment_active_content"):result(true);
  }
  if([".docx",".xlsx",".ods"].includes(extension))return inspectOfficeZip(filePath,extension);
  return result(false,"attachment_type_unsupported");
}

module.exports={validateAttachment,inspectOfficeZip};
