package com.example;

import java.util.Objects;

/**
 * Small immutable value used by the release gate fixture.
 */
public final class Greeter {

    private final String name;

    /**
     * Creates a greeter for one name.
     *
     * @param name non-null display name
     */
    public Greeter(String name) {
        this.name = Objects.requireNonNull(name, "name");
    }

    /**
     * Returns the display name.
     *
     * @return display name
     */
    public String name() {
        return name;
    }

    /**
     * Builds the greeting text.
     *
     * @return greeting text
     */
    public String greet() {
        return "Hello, " + name + "!";
    }
}
