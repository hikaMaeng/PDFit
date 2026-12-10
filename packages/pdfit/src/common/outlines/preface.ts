const PREFACE_TITLE = /^(?:옮긴이\s*머릿?말|머릿?말|들어\s*가기|들어가며|들어가는\s*말|시작하며|프롤로그|서문|서언|저자\s*서문|책을\s*펴내며|한국의\s*독자들에게|(?:이\s*책|본서)(?:의\s*(?:구성|개요|소개)|에\s*(?:대해|관해|대하여|관하여))|책\s*소개|about\s+(?:this|the)\s+book|preface|foreword|introduction|prologue|introducción|avant-propos|introdução|前言|序言|はじめに|まえがき)(?:$|\s|[.:：])/iu;

export function isBookPreface(title: string) {
  return PREFACE_TITLE.test(title.normalize('NFKC').trim());
}
