"use strict";

const OPENAI_MODELS = Object.freeze([
  {id:"gpt-transcribe",name:"GPT Transcribe — точнее (рекомендуется)"},
  {id:"gpt-4o-mini-transcribe",name:"GPT-4o mini Transcribe — экономичнее"}
]);

const OPENROUTER_FALLBACK_MODELS = Object.freeze([
  {id:"openai/gpt-transcribe",name:"OpenAI GPT Transcribe"},
  {id:"mistralai/voxtral-mini-3b-2507",name:"Mistral Voxtral Mini 3B"}
]);

const LOCAL_MODELS = Object.freeze([
  {
    id:"base-q5_1",
    name:"Base multilingual Q5 — быстрее",
    fileName:"ggml-base-q5_1.bin",
    url:"https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin",
    bytes:59707625,
    sha256:"422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898"
  },
  {
    id:"small-q5_1",
    name:"Small multilingual Q5 — точнее (рекомендуется)",
    fileName:"ggml-small-q5_1.bin",
    url:"https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
    bytes:190085487,
    sha256:"ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb"
  }
]);

const WHISPER_RUNTIME = Object.freeze({
  version:"v1.9.1",
  archive:"whisper-bin-x64.zip",
  archiveSha256:"7d8be46ecd31828e1eb7a2ecdd0d6b314feafd82163038ab6092594b0a063539"
});

function findLocalModel(id){return LOCAL_MODELS.find(model=>model.id===String(id||""))||null;}
function isOpenAIModel(id){return OPENAI_MODELS.some(model=>model.id===String(id||""));}

module.exports={OPENAI_MODELS,OPENROUTER_FALLBACK_MODELS,LOCAL_MODELS,WHISPER_RUNTIME,findLocalModel,isOpenAIModel};
