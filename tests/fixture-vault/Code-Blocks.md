# Code blocks inside other blocks

Blocks inside list items are code as well:

- [ ] Parent around a block
  ```markdown
  - [ ] example line in a list item
  ```
  - [ ] Child around a block
- ```markdown
  - [ ] example line in a block on the item's own line
  ```

1. [ ] Numbered around a block

   ~~~
   - [ ] example line under a number

   - [ ] example line after a blank one
   ~~~

- An item whose block is never closed
  ```
  - [ ] example line without a closing fence
- [ ] After an unclosed one, around a block

> [!example]
> ```
> - [ ] example line in a callout
> ```
> - [ ] Callout around a block
>   with a second line
>
>   ```
>   - [ ] example line in a list in a callout
>   ```
>     - [ ] Callout child around a block

```this is inline code, not the start of a block```

- [ ] Below inline code, around a block
