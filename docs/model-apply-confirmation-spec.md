# 모델 설정 적용과 확인

## 적용 버튼

설정에서 공급자를 바꾸거나, 선택한 공급자의 아래 값 중 하나가 저장된 값과 다르면 적용 버튼을 활성화한다. 내장 모델은 `Load & Apply`, 외부 공급자는 `Apply Changes`로 표시한다.

| 선택한 공급자 | 적용을 기다리는 설정 |
|---|---|
| 내장 모델 | 모델, GPU 사용 |
| Ollama | 서버 URL, 모델 |
| OpenAI / Compatible | 서버 URL, API 키, 모델 선택 또는 사용자 지정 모델 ID, 사용자 지정 모델의 `Max tokens` |
| Google Gemini | API 키, 모델 선택 또는 사용자 지정 모델 ID |

OpenAI와 Gemini의 입력 칸은 입력할 때마다 버튼과 설명을 바로 갱신한다. 변경이 있으면 “Apply the selected model configuration. This will rebuild the similarity index.”를 표시한다. 선택한 공급자와 해당 값이 모두 저장된 값으로 돌아오면 버튼을 끄고 “No changes to apply. Modify settings above to enable this button.”을 표시한다.

`Price per 1M tokens`는 사용 비용을 계산하는 설정으로 입력값을 별도로 저장한다. 가격만 바꾸면 모델 적용 버튼은 꺼진 상태를 유지한다.

버튼을 누르면 그 시점에 선택한 공급자와 입력한 값을 읽고, 적용할 변경이 있으면 확인 창을 연다. 창에서 `Continue`를 누르면 선택한 공급자의 설정을 저장한 뒤 모델을 다시 불러오고 색인을 재구성한다. 취소하면 편집 중이던 값으로 모델을 적용하지 않는다. `Max tokens`가 숫자로 해석되지 않거나 비어 있으면 적용할 때 기존 저장값을 사용한다.

## 확인 창

빈 색인에 처음 색인하거나 같은 모델로 다시 색인할 때 확인 창은 공급자 이름을 표시한다.
OpenAI 호환 설정에서는 저장된 URL보다 이번에 적용할 URL을 우선한다.
빈 URL과 기본 OpenAI URL은 `OpenAI`, 다른 유효한 URL은 포트를 포함한 host로 표시한다.
자격증명·경로·쿼리는 표시하지 않으며, 파싱할 수 없는 URL은 `configured server`로 표시한다.

색인이 있거나 크기를 모르는 상태에서 공급자나 모델을 바꾸면 기존 모델 변경 문구를 유지한다.
내장 공급자는 기존 다운로드 문구를 유지한다.

## 적용 뒤

같은 공급자·같은 모델로 적용해도 공급자 연결을 새로 만든다: 이번에 적용한 URL·API 키·max tokens·GPU 설정이 뒤따르는 재색인에 쓰인다.
새 모델 로드가 실패해 저장 색인이 옛 모델 벡터로 남은 뒤 다음 시작(또는 재시도)에 새 모델이 로드되면, 크기가 다른 저장 벡터는 열지 않고 버린 뒤 모든 노트를 다시 색인한다.

## 지도 변경분

- 흐름 T4에 공급자 설정 편집과 확인을 표시한다.
- 화면 `settings`의 `partial-unapplied-model`에서 적용하면 `load-model-modal`로 전환한다.
