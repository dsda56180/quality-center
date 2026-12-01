package com.example;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class GreeterTest {

    @Test
    void keepsName() {
        assertEquals("Ada", new Greeter("Ada").name());
    }

    @Test
    void greetsWithName() {
        assertEquals("Hello, Ada!", new Greeter("Ada").greet());
    }

    @Test
    void supportsEmptyName() {
        assertEquals("Hello, !", new Greeter("").greet());
    }

    @Test
    void supportsUnicodeName() {
        assertEquals("Hello, 豆包!", new Greeter("豆包").greet());
    }

    @Test
    void rejectsNullName() {
        assertThrows(NullPointerException.class, () -> new Greeter(null));
    }

    @Test
    void keepsWhitespace() {
        assertEquals(" A ", new Greeter(" A ").name());
    }

    @Test
    void greetingStartsWithHello() {
        assertTrue(new Greeter("Ada").greet().startsWith("Hello, "));
    }

    @Test
    void greetingEndsWithBang() {
        assertTrue(new Greeter("Ada").greet().endsWith("!"));
    }

    @Test
    void sameInputSameOutput() {
        assertEquals(new Greeter("Ada").greet(), new Greeter("Ada").greet());
    }

    @Test
    void nameIsNotTrimmed() {
        assertEquals(3, new Greeter(" A ").name().length());
    }
}
