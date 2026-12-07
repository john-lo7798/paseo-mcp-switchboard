import { createElement, useState } from "react";

export function MockTextInput(props) {
  const [text, setText] = useState(props.defaultValue ?? "");
  return createElement("TextInput", {
    ...props,
    displayedText: props.value ?? text,
    onChangeText: props.onChangeText && ((next) => {
      setText(next);
      props.onChangeText(next);
    }),
  });
}
