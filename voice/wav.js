"use strict";

const TARGET_SAMPLE_RATE=16000;
const MAX_DURATION_SECONDS=590;
const MAX_WAV_BYTES=TARGET_SAMPLE_RATE*2*MAX_DURATION_SECONDS+44;

function audioBytes(value){
  if(Buffer.isBuffer(value))return value;
  if(value instanceof ArrayBuffer||Object.prototype.toString.call(value)==="[object ArrayBuffer]")return Buffer.from(value);
  if(ArrayBuffer.isView(value))return Buffer.from(value.buffer,value.byteOffset,value.byteLength);
  throw new Error("Аудиоданные имеют неподдерживаемый формат.");
}

function inspectPcmWav(value,{maxDurationSeconds=MAX_DURATION_SECONDS}={}){
  const buffer=audioBytes(value);
  if(buffer.length<44||buffer.toString("ascii",0,4)!=="RIFF"||buffer.toString("ascii",8,12)!=="WAVE")throw new Error("Запись не является WAV-файлом.");
  let offset=12,format=null,dataBytes=null;
  while(offset+8<=buffer.length){
    const id=buffer.toString("ascii",offset,offset+4),size=buffer.readUInt32LE(offset+4),start=offset+8,end=start+size;
    if(end>buffer.length)throw new Error("WAV-файл повреждён.");
    if(id==="fmt "&&size>=16)format={audioFormat:buffer.readUInt16LE(start),channels:buffer.readUInt16LE(start+2),sampleRate:buffer.readUInt32LE(start+4),byteRate:buffer.readUInt32LE(start+8),blockAlign:buffer.readUInt16LE(start+12),bitsPerSample:buffer.readUInt16LE(start+14)};
    if(id==="data")dataBytes=size;
    offset=end+(size%2);
  }
  if(!format||dataBytes===null)throw new Error("В WAV-файле отсутствуют обязательные блоки.");
  if(format.byteRate!==TARGET_SAMPLE_RATE*2)throw new Error("Неверная скорость WAV PCM16.");
  if(format.audioFormat!==1||format.channels!==1||format.sampleRate!==TARGET_SAMPLE_RATE||format.bitsPerSample!==16||format.blockAlign!==2)throw new Error("Ожидается моно WAV PCM16 с частотой 16 кГц.");
  const durationSeconds=dataBytes/format.byteRate;
  if(!Number.isFinite(durationSeconds)||durationSeconds<=0)throw new Error("Запись пуста.");
  if(durationSeconds>maxDurationSeconds+.05)throw new Error(`Запись длиннее ${maxDurationSeconds} секунд.`);
  if(buffer.length>MAX_WAV_BYTES+4096)throw new Error("Запись превышает допустимый размер.");
  return {buffer,durationSeconds,dataBytes,...format};
}

module.exports={TARGET_SAMPLE_RATE,MAX_DURATION_SECONDS,MAX_WAV_BYTES,audioBytes,inspectPcmWav};
