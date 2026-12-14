"use strict";
const ROLE_FILES = Object.freeze({advisor:"ADVISOR",analyst:"ANALYST",editor:"EDITOR","material-reviewer":"MATERIAL-REVIEWER",executor:"EXECUTOR","implementation-reviewer":"IMPLEMENTATION-REVIEWER"});
const ROLES = Object.freeze(Object.keys(ROLE_FILES));
const ROLE_TITLES = Object.freeze({advisor:"Советник",analyst:"Аналитик",editor:"Редактор материалов","material-reviewer":"Проверяющий материалов",executor:"Исполнитель","implementation-reviewer":"Проверяющий внедрения"});
const isReviewer = role => ["material-reviewer","implementation-reviewer"].includes(role);
module.exports = {ROLES,ROLE_FILES,ROLE_TITLES,isReviewer};
